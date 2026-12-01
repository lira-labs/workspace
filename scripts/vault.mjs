#!/usr/bin/env node
'use strict';

/**
 * Cofre Criptografado do Repositório (`secrets.vault.enc`)
 * Algoritmo: AES-256-GCM com PBKDF2-SHA256 (310.000 iterações, salt 16B, IV 12B).
 * Uso (Windows/Linux/macOS):
 *   node scripts/vault.mjs unlock
 *   node scripts/vault.mjs set CHAVE "VALOR"
 *   node scripts/vault.mjs export-env   (grava grafoparada/web/.env.local, ignorado no .gitignore)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REPO_ROOT = path.resolve(__dirname, '..');
const VAULT_FILE = path.join(REPO_ROOT, 'secrets.vault.enc');
const ENV_OUT_FILE = path.join(REPO_ROOT, 'grafoparada', 'web', '.env.local');
const PBKDF2_ITERS = 310000;

function deriveKey(password, salt) {
  return crypto.pbkdf2Sync(String(password), salt, PBKDF2_ITERS, 32, 'sha256');
}

function encryptJson(obj, password) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify(
    {
      version: 1,
      alg: 'aes-256-gcm',
      kdf: 'pbkdf2-sha256',
      iterations: PBKDF2_ITERS,
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: ciphertext.toString('base64')
    },
    null,
    2
  ) + '\n';
}

function decryptVault(password) {
  if (!fs.existsSync(VAULT_FILE)) {
    return {};
  }
  const raw = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8'));
  const salt = Buffer.from(raw.salt, 'base64');
  const iv = Buffer.from(raw.iv, 'base64');
  const tag = Buffer.from(raw.tag, 'base64');
  const data = Buffer.from(raw.data, 'base64');
  const key = deriveKey(password, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

function askPassword() {
  if (process.env.VAULT_PASSWORD) {
    return Promise.resolve(process.env.VAULT_PASSWORD);
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question('Senha do cofre (secrets.vault.enc): ', (ans) => {
      rl.close();
      resolve(ans);
    });
  });
}

async function main() {
  const cmd = process.argv[2] || 'unlock';
  const password = await askPassword();
  if (!password) {
    console.error('Erro: senha vazia.');
    process.exit(1);
  }

  let secrets;
  try {
    secrets = decryptVault(password);
  } catch (_err) {
    console.error('Erro: senha incorreta ou cofre corrompido.');
    process.exit(1);
  }

  if (cmd === 'unlock' || cmd === 'get') {
    const keyName = process.argv[3];
    if (keyName) {
      if (!(keyName in secrets)) {
        console.error(`Chave não encontrada: ${keyName}`);
        process.exit(1);
      }
      console.log(secrets[keyName]);
    } else {
      console.log(JSON.stringify(secrets, null, 2));
    }
    return;
  }

  if (cmd === 'set') {
    const k = process.argv[3];
    const v = process.argv[4];
    if (!k || v === undefined) {
      console.error('Uso: node scripts/vault.mjs set CHAVE "VALOR"');
      process.exit(1);
    }
    secrets[k] = v;
    secrets._updated_at = new Date().toISOString();
    fs.writeFileSync(VAULT_FILE, encryptJson(secrets, password), 'utf8');
    console.log(`Chave '${k}' salva e cofre recriptografado em secrets.vault.enc.`);
    return;
  }

  if (cmd === 'export-env') {
    const lines = Object.entries(secrets)
      .filter(([k]) => !k.startsWith('_'))
      .map(([k, v]) => `${k}=${String(v).replace(/\r?\n/g, '')}`);
    fs.writeFileSync(ENV_OUT_FILE, lines.join('\n') + '\n', 'utf8');
    console.log(`Exportado para ${path.relative(REPO_ROOT, ENV_OUT_FILE)} (ignorado pelo Git).`);
    return;
  }

  console.error('Comandos: unlock | get CHAVE | set CHAVE "VALOR" | export-env');
  process.exit(1);
}

main();
