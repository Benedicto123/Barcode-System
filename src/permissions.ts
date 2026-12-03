import type { Role } from './db';

export function canManageProducts(role: Role) {
  return role === 'owner' || role === 'admin';
}

export function canViewReports(role: Role) {
  return role === 'owner' || role === 'admin';
}
