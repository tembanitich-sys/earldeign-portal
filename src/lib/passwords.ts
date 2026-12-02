import { hash, verify } from "@node-rs/argon2";
import crypto from "node:crypto";
import { DomainError } from "./errors";

export async function hashPassword(pw: string) {
  return hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifyPassword(hashStr: string, pw: string) {
  try {
    return await verify(hashStr, pw);
  } catch {
    return false;
  }
}

export const PASSWORD_HINT = "At least 8 characters, with a capital letter, a small letter, a number and a special character (for example ! @ # ?).";

// Words that make a password easy to guess for this portal.
const BLOCKED_WORDS = ["password", "passw0rd", "earldeign", "bullion", "qwerty", "123456", "welcome", "letmein", "admin"];

/** Minimum 8 characters with upper case, lower case, a number and a special character; obvious words refused. */
export function checkPasswordPolicy(pw: string) {
  const missing: string[] = [];
  if (pw.length < 8) missing.push("at least 8 characters");
  if (!/[A-Z]/.test(pw)) missing.push("a capital letter");
  if (!/[a-z]/.test(pw)) missing.push("a small letter");
  if (!/\d/.test(pw)) missing.push("a number");
  if (!/[^A-Za-z0-9]/.test(pw)) missing.push("a special character such as ! @ # ?");
  if (missing.length) {
    const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} and ${missing[missing.length - 1]}`;
    throw new DomainError(`The password needs ${list}.`);
  }
  const lower = pw.toLowerCase();
  if (BLOCKED_WORDS.some((w) => lower.includes(w))) throw new DomainError("That password contains a common or easily guessed word (such as \"password\" or the company name). Choose something less predictable.");
}

/** Temporary password shown once to the Super Admin, e.g. "Kfq7-Lm2x-Pw9r". */
export function temporaryPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const pick = () => Array.from(crypto.randomBytes(4), (b) => alphabet[b % alphabet.length]).join("");
  return `${pick()}-${pick()}-${pick()}`;
}
