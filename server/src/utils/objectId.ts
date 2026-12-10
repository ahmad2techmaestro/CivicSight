import { isValidObjectId } from 'mongoose';
import { badRequest } from './errors.js';
export const oid = (v: unknown, label = 'id') => { if (typeof v !== 'string' || !isValidObjectId(v)) throw badRequest(`Invalid ${label}`); return v; };
