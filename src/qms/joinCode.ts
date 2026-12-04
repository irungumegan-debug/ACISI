import crypto from 'node:crypto';
import { prisma } from '../db/prisma';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A new, unused code for a clinic's QR poster link (8 characters). */
export async function newJoinCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    let code = '';
    for (const b of crypto.randomBytes(8)) code += ALPHABET[b % ALPHABET.length];
    if (!(await prisma.clinic.findUnique({ where: { qmsJoinCode: code }, select: { id: true } }))) return code;
  }
  throw new Error('Could not make a unique QMS join code');
}
