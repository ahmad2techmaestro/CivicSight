export const ROLES = ['super_admin', 'org_admin', 'infrastructure_manager', 'field_inspector', 'data_analyst', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

// Higher number = more privilege. Used for "at least" checks and to prevent privilege escalation.
export const ROLE_RANK: Record<Role, number> = {
  viewer: 1, data_analyst: 2, field_inspector: 3, infrastructure_manager: 4, org_admin: 5, super_admin: 6,
};

export type Permission =
  | 'dashboard:read' | 'assets:read' | 'assets:write' | 'incidents:read' | 'incidents:write'
  | 'inspections:write' | 'maintenance:read' | 'maintenance:write' | 'maintenance:approve' | 'detections:run' | 'analytics:read' | 'agents:approve' | 'users:read' | 'users:manage' | 'audit:read' | 'settings:manage' | 'evidence:write' | 'evidence:verify' | 'predictions:run' | 'knowledge:write' | 'agents:run';

const P: Record<Role, Permission[]> = {
  viewer: ['dashboard:read', 'assets:read', 'incidents:read', 'maintenance:read'],
  data_analyst: ['dashboard:read', 'assets:read', 'incidents:read', 'maintenance:read', 'analytics:read', 'evidence:write', 'predictions:run', 'knowledge:write', 'agents:run'],
  field_inspector: ['dashboard:read', 'assets:read', 'incidents:read', 'incidents:write', 'inspections:write', 'maintenance:read', 'detections:run', 'evidence:write', 'agents:run'],
  infrastructure_manager: ['dashboard:read', 'assets:read', 'assets:write', 'incidents:read', 'incidents:write', 'inspections:write', 'maintenance:read', 'maintenance:write', 'maintenance:approve', 'detections:run', 'analytics:read', 'agents:approve', 'evidence:write', 'evidence:verify', 'predictions:run', 'knowledge:write', 'agents:run'],
  org_admin: ['dashboard:read', 'assets:read', 'assets:write', 'incidents:read', 'incidents:write', 'inspections:write', 'maintenance:read', 'maintenance:write', 'maintenance:approve', 'detections:run', 'analytics:read', 'agents:approve', 'users:read', 'users:manage', 'audit:read', 'evidence:write', 'evidence:verify', 'predictions:run', 'knowledge:write', 'agents:run'],
  super_admin: ['dashboard:read', 'assets:read', 'assets:write', 'incidents:read', 'incidents:write', 'inspections:write', 'maintenance:read', 'maintenance:write', 'maintenance:approve', 'detections:run', 'analytics:read', 'agents:approve', 'users:read', 'users:manage', 'audit:read', 'settings:manage', 'evidence:write', 'evidence:verify', 'predictions:run', 'knowledge:write', 'agents:run'],
};
export const permissionsFor = (role: Role): Permission[] => P[role];
export const can = (role: Role, perm: Permission) => P[role].includes(perm);
