import type { Role } from './config/roles.js';
declare global {
  namespace Express {
    interface Request { user?: { id: string; email: string; role: Role; name: string } }
  }
}
export {};
