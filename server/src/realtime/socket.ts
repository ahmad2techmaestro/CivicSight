import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { queuesEnabled, redis } from '../queue/index.js';
import { logger } from '../utils/logger.js';

let io: Server | null = null;
/** Rooms: `all` (every authenticated user), `role:<role>`, `user:<id>`. With Redis, the adapter makes emits reach clients on any API instance. */
export function initSocket(server: HttpServer) {
  io = new Server(server, { cors: { origin: env.CLIENT_ORIGIN.split(','), credentials: true } });
  if (queuesEnabled()) { const pub = redis(); io.adapter(createAdapter(pub, pub.duplicate())); }

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token as string | undefined;
      if (!token) return next(new Error('unauthorized'));
      const p = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
      const user = await User.findById(p.sub);
      if (!user || !user.isActive) return next(new Error('unauthorized'));
      socket.data = { userId: user.id, role: user.role, exp: (p.exp ?? 0) * 1000 };
      next();
    } catch { next(new Error('unauthorized')); }
  });

  io.on('connection', (socket) => {
    const { userId, role, exp } = socket.data;
    socket.join(['all', `role:${role}`, `user:${userId}`]);
    socket.emit('system:hello', { at: new Date().toISOString() });
    // Access tokens expire; drop the socket at expiry so the client reconnects with a freshly refreshed token.
    const timer = setTimeout(() => socket.disconnect(true), Math.max(1000, exp - Date.now()));
    socket.on('disconnect', () => clearTimeout(timer));
  });
  return io;
}
export const emitToRoom = (room: string, event: string, payload: unknown) => { try { io?.to(room).emit(event, payload); } catch (err) { logger.error({ err }, 'socket emit failed'); } };
export const emit = (event: string, payload: unknown) => emitToRoom('all', event, payload);
export const connectedClients = () => io?.engine?.clientsCount ?? 0;
export async function closeSocket() { await io?.close(); io = null; }
