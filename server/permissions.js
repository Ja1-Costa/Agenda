// Papéis e permissões da equipe. Toda rota do painel chama can()/require() no backend.
import { HttpError } from './http-error.js';

export const ROLES = {
  owner: { rank: 4, label: 'Proprietário' },
  manager: { rank: 3, label: 'Gerente' },
  receptionist: { rank: 2, label: 'Recepcionista' },
  professional: { rank: 1, label: 'Profissional' },
};

export const PERMS = {
  'dashboard.view': 'Ver a visão geral',
  'finance.view': 'Ver faturamento e comissões de todos',
  'agenda.all': 'Ver a agenda de todos os profissionais',
  'agenda.manage': 'Criar, remarcar, bloquear e cancelar atendimentos',
  'clients.view': 'Ver clientes',
  'clients.edit': 'Cadastrar e editar clientes',
  'crm.use': 'Usar o CRM e contatar clientes',
  'crm.templates': 'Editar modelos de mensagem e regras do CRM',
  'catalog.manage': 'Gerenciar serviços e profissionais',
  'commissions.manage': 'Editar comissões',
  'settings.manage': 'Alterar configurações e aparência',
  'audit.view': 'Ver registro de auditoria',
  'staff.manage': 'Convidar equipe e definir permissões',
};

const ALL = Object.keys(PERMS);
export const ROLE_PERMS = {
  owner: ALL,
  manager: ALL.filter((p) => p !== 'staff.manage'),
  receptionist: ['dashboard.view', 'agenda.all', 'agenda.manage', 'clients.view', 'clients.edit', 'crm.use'],
  professional: ['dashboard.view', 'agenda.manage', 'clients.view'],
};
// Só o proprietário convida e gerencia a equipe; essa permissão não pode ser delegada.
export const GRANTABLE = ALL.filter((p) => p !== 'staff.manage');

export function effectivePerms(m) {
  const add = JSON.parse(m.perms_add || '[]').filter((p) => GRANTABLE.includes(p));
  const remove = new Set(JSON.parse(m.perms_remove || '[]'));
  const set = new Set([...(ROLE_PERMS[m.role] || []), ...add].filter((p) => !remove.has(p) || m.role === 'owner'));
  if (m.role !== 'owner') set.delete('staff.manage');
  return set;
}

export const isPrivileged = (role) => role === 'owner' || role === 'manager';

/** Pode `actor` atribuir `role` a outra pessoa? Só papéis abaixo do seu, e só com staff.manage. */
export function canAssign(actor, role) {
  return actor.perms.has('staff.manage') && ROLES[role] && ROLES[role].rank < ROLES[actor.membership.role].rank;
}

/** Pode `actor` alterar o vínculo `target`? Nunca o próprio, nunca alguém de nível igual ou maior. */
export function canManageMember(actor, target) {
  if (!actor.perms.has('staff.manage')) return false;
  if (target.user_id === actor.user.id) return false;
  return ROLES[target.role].rank < ROLES[actor.membership.role].rank;
}

export function requirePerm(ctx, perm) {
  if (!ctx.perms.has(perm)) throw new HttpError(403, 'Seu perfil não tem permissão para esta ação', { code: 'forbidden', perm });
}

/** Profissional sem "agenda.all" só enxerga a própria agenda. */
export function proScope(ctx) {
  return ctx.perms.has('agenda.all') ? null : ctx.membership.pro_id || '__none__';
}
