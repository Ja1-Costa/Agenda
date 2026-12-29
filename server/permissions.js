// Papéis e permissões do app de Gestão. O colaborador usa o mesmo app, com acesso só ao que é dele. Toda rota da equipe passa por requirePerm()/proScope() no backend.
import { HttpError } from './http-error.js';

export const ROLES = {
  owner: { rank: 4, label: 'Proprietário' },
  manager: { rank: 3, label: 'Gerente' },
  receptionist: { rank: 2, label: 'Recepção' },
  professional: { rank: 1, label: 'Colaborador' },
};

const ALL = ['dashboard.view', 'finance.view', 'agenda.all', 'agenda.manage', 'clients.view', 'clients.edit', 'clients.merge', 'crm.use', 'crm.templates',
  'catalog.manage', 'commissions.manage', 'settings.manage', 'audit.view', 'staff.manage'];
const ROLE_PERMS = {
  owner: ALL,
  manager: ALL.filter((p) => p !== 'staff.manage'),
  receptionist: ['dashboard.view', 'agenda.all', 'agenda.manage', 'clients.view', 'clients.edit', 'crm.use'],
  professional: ['agenda.manage'],
};

export function effectivePerms(m) {
  const add = JSON.parse(m.perms_add || '[]').filter((p) => ALL.includes(p) && p !== 'staff.manage');
  const remove = new Set(JSON.parse(m.perms_remove || '[]'));
  const set = new Set([...(ROLE_PERMS[m.role] || []), ...(m.role === 'professional' ? [] : add)].filter((p) => m.role === 'owner' || !remove.has(p)));
  return set;
}

export function requirePerm(ctx, perm) {
  if (!ctx.perms.has(perm)) throw new HttpError(403, 'Seu perfil não tem permissão para esta ação', { code: 'forbidden' });
}

/** Sem "agenda.all" a pessoa só enxerga a própria agenda. */
export function proScope(ctx) {
  return ctx.perms.has('agenda.all') ? null : ctx.staff.pro_id || '__none__';
}
