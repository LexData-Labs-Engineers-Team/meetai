import { Router } from 'express';
import { getSetupStatus, startSetup } from '../services/setup.service.js';

// Model download status for the setup screen. No login needed: it holds no user data.
const router = Router();

router.get('/status', (_req, res) => {
  res.json(getSetupStatus());
});

// Only this computer may start downloads (the server can also be reached from the network).
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
router.post('/start', (req, res) => {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? '')) {
    res.status(403).json({ error: 'Setup can only be started on this computer.' });
    return;
  }
  startSetup().catch((error) => console.error('Setup failed:', error));
  res.json(getSetupStatus());
});

export default router;
