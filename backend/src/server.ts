import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import { openDatabase } from './db/index.js';
import authRoutes from './routes/auth.routes.js';
import meetingRoutes from './routes/meeting.routes.js';
import adminRoutes from './routes/admin.routes.js';
import externalRoutes from './routes/external.routes.js';
import setupRoutes from './routes/setup.routes.js';
import { startSetup } from './services/setup.service.js';
import { resumeUnfinishedMeetings } from './services/meeting.service.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import path from 'path';
import fs from 'fs';
import http from 'http';

// Load environment variables
dotenv.config();

// Fix DNS resolution issues by forcing Google DNS
import dns from 'dns';
try {
  dns.setServers(['8.8.8.8', '8.8.4.4']);
  console.log('✅ Applied DNS Fix: Forced Google DNS');
} catch (e) {
  console.error('❌ Failed to apply DNS fix:', e);
}

const app = express();
const PORT = process.env.PORT || 5000;

// When FRONTEND_DIST is set (desktop app), this server also serves the built React UI.
const frontendDist = process.env.FRONTEND_DIST;
const servesFrontend = !!frontendDist && fs.existsSync(path.join(frontendDist, 'index.html'));

// Security middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  // The React UI talks to Firebase/Google directly, which the default CSP and COOP would block.
  ...(servesFrontend ? { contentSecurityPolicy: false, crossOriginOpenerPolicy: false } : {}),
}));

// CORS configuration - Allow multiple origins for development
const allowedOrigins = [
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://192.168.140.36:8080',
  'http://192.168.92.1:8080',
  'http://192.168.175.1:8080',
  'https://teams.microsoft.com',
  'https://meet.google.com',
  'https://zoom.us',
  'https://app.zoom.us',
  process.env.CORS_ORIGIN,
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps or curl requests)
      if (!origin) return callback(null, true);

      // Allow chrome-extension:// origins (for browser extensions)
      if (origin.startsWith('chrome-extension://')) {
        return callback(null, true);
      }

      // Check if origin is in allowed list or matches localhost pattern
      if (allowedOrigins.includes(origin) || origin.match(/^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+):\d+$/)) {
        callback(null, true);
      } else {
        console.error('CORS blocked origin:', origin);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
  })
);

// Compression
app.use(compression());

// Logging (not the live-text requests: about one a second while recording)
app.use(
  morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev', {
    skip: (req) => req.originalUrl.startsWith('/api/meetings/live-audio'),
  })
);

// Body parsing
app.use(express.json({ limit: '5gb' }));
app.use(express.urlencoded({ extended: true, limit: '5gb' }));

// Serve uploads statically to allow playback of locally saved files
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')));

// Rate limiting for other devices. Requests from this computer (the desktop app, local dev)
// are not limited: polling a long Bangla job every 5 s alone used up the old 100-request limit.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // per IP per window: enough for status polling plus normal use
  skip: (req) => LOOPBACK.has(req.ip ?? '') || LOOPBACK.has(req.socket.remoteAddress ?? ''),
  message: 'Too many requests from this IP, please try again later.',
});
app.use('/api/', limiter);

// Desktop app: serve the React UI and let client-side routes (e.g. /meetings) load index.html
if (servesFrontend) {
  app.use(express.static(frontendDist!));
  app.get(/^\/(?!api\/|uploads\/|health$).*/, (req, res) => {
    res.sendFile(path.join(frontendDist!, 'index.html'));
  });
}

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    name: 'MeetingMind API',
    version: '1.0.0',
    status: 'running',
    message: 'Welcome to MeetingMind API',
    endpoints: {
      health: '/health',
      auth: '/api/auth',
      meetings: '/api/meetings',
      admin: '/api/admin',
      external: '/api/external',
    },
  });
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/meetings', meetingRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/external', externalRoutes);
app.use('/api/setup', setupRoutes);

// 404 handler
app.use(notFoundHandler);

// Error handler
app.use(errorHandler);

// Start server
const startServer = async () => {
  try {
    // Open (or create) the local SQLite database file
    openDatabase();

    // Desktop app (LISTEN_LOCAL_ONLY=1): only this computer can connect. Listening on the
    // network would also make Windows Firewall ask the user for permission on first start.
    // Both 127.0.0.1 and ::1, because the app window may reach "localhost" either way.
    if (process.env.LISTEN_LOCAL_ONLY === '1') {
      http.createServer(app).listen(Number(PORT), '::1').on('error', (error: Error) => {
        console.warn('IPv6 localhost not available:', error.message); // IPv4 below still works
      });
    }
    const host = process.env.LISTEN_LOCAL_ONLY === '1' ? '127.0.0.1' : undefined;
    app.listen(Number(PORT), host as string, () => {
      console.log(`🚀 Server running on port ${PORT}${host ? ' (this computer only)' : ''}`);
      console.log(`📝 Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`🌐 CORS Origin: ${process.env.CORS_ORIGIN || 'http://localhost:8080'}`);
      // Check the AI models and download any that are missing (first run on a new PC)
      startSetup().catch((error) => console.error('Model setup failed:', error));
      // Continue videos that were interrupted when the app was last closed
      try {
        resumeUnfinishedMeetings();
      } catch (error) {
        console.error('Could not resume unfinished meetings:', error);
      }
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received. Shutting down gracefully...');
  process.exit(0);
});

startServer();
