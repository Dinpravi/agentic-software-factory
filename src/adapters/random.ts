import { randomBytes } from 'node:crypto';

/** Source of random bytes, injectable so ID generation is testable. */
export interface RandomPort {
  bytes(count: number): Uint8Array;
}

/** Cryptographically strong randomness from the OS. */
export const cryptoRandom: RandomPort = {
  bytes: (count) => randomBytes(count),
};
