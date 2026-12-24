import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.js';
import {
  analyticsTotals,
  countMeetings,
  countUsers,
  findUserById,
  listMeetingsWithOwner,
  listUsers,
  updateUser,
} from '../db/index.js';

export const getAllUsers = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { limit = 20, offset = 0 } = req.query;

    const users = listUsers(Number(limit), Number(offset));
    const total = countUsers();

    res.json({
      users,
      total,
      limit: Number(limit),
      offset: Number(offset),
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getAllMeetings = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { status, limit = 20, offset = 0 } = req.query;

    const filter = { status: status ? String(status) : undefined };
    const meetings = listMeetingsWithOwner(filter, Number(limit), Number(offset));
    const total = countMeetings(filter);

    res.json({
      meetings,
      total,
      limit: Number(limit),
      offset: Number(offset),
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getAnalytics = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const totalUsers = countUsers();
    const totalMeetings = countMeetings();
    const completedMeetings = countMeetings({ status: 'completed' });
    const failedMeetings = countMeetings({ status: 'failed' });
    const analytics = analyticsTotals();

    res.json({
      users: {
        total: totalUsers,
      },
      meetings: {
        total: totalMeetings,
        completed: completedMeetings,
        failed: failedMeetings,
        processing: totalMeetings - completedMeetings - failedMeetings,
      },
      analytics,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const updateUserRole = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { userId } = req.params;
    const { role } = req.body;

    if (!['user', 'admin'].includes(role)) {
      res.status(400).json({ error: 'Invalid role' });
      return;
    }

    const user = findUserById(userId) ? updateUser(userId, { role }) : null;

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.json({ message: 'User role updated', user });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};
