import * as Crypto from 'expo-crypto';

export function normalizePin(pin: string) {
  return pin.trim();
}

export async function hashPin(pin: string) {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, normalizePin(pin));
}
