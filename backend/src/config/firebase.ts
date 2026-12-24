import admin from 'firebase-admin';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

const projectId = process.env.FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');

if (!projectId || projectId.startsWith('your-')) {
  throw new Error('Missing FIREBASE_PROJECT_ID in environment variables');
}

// A real service-account key is needed only for Firebase Storage and user management.
// Verifying users' ID tokens works with the project ID alone.
const hasServiceAccount =
  !!clientEmail &&
  !clientEmail.includes('xxxxx') &&
  !!privateKey &&
  privateKey.includes('BEGIN PRIVATE KEY') &&
  !privateKey.includes('\n...\n');

if (!admin.apps.length) {
  if (hasServiceAccount) {
    admin.initializeApp({
      credential: admin.credential.cert({ projectId, clientEmail, privateKey } as admin.ServiceAccount),
      storageBucket: `${projectId}.appspot.com`,
    });
  } else {
    console.warn(
      '⚠️  Firebase service account not set: running with project ID only. ' +
        'Login verification works; Firebase Storage uploads will fall back to local storage.'
    );
    admin.initializeApp({
      projectId,
      storageBucket: `${projectId}.appspot.com`,
    });
  }
}

export const firebaseAuth = getAuth();
export const firebaseStorage = getStorage();
export default admin;
