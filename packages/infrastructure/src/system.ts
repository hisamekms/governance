import { createHash, randomBytes } from 'node:crypto';
import type { ChangeManagement } from '@governance/core';

export const systemClock: ChangeManagement.Clock = { now: () => new Date().toISOString() };
export const sha256Hasher: ChangeManagement.Hasher = { sha256: (t) => createHash('sha256').update(t).digest('hex') };
export const randomIds: ChangeManagement.Ids = { changeSetId: () => `cs_${Date.now().toString(36)}${randomBytes(5).toString('hex')}` };
export const newToken = (): string => `gov_${randomBytes(24).toString('base64url')}`;
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
