// A conta Google do colaborador (quem tem a agenda conectada).
import { db } from './db.js';

export const proUser = (proId) => db.prepare('SELECT u.* FROM staff s JOIN users u ON u.id = s.user_id WHERE s.pro_id = ? AND s.active = 1').get(proId);
