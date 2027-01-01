// CREAM nd COOKIE — End-to-End Encryption (Web Crypto API)

const CreamCrypto = {
  async hashPassword(password) {
    const enc = new TextEncoder().encode(password);
    const hash = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  },

  async generateIdentityKeyPair() {
    return crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey']
    );
  },

  async getOrCreateRoomKey(roomId) {
    const storageKey = `cnc_room_key_${roomId}`;
    let jwkStr = localStorage.getItem(storageKey);
    if (jwkStr) {
      const jwk = JSON.parse(jwkStr);
      return crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt']
      );
    }
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
    const exported = await crypto.subtle.exportKey('jwk', key);
    localStorage.setItem(storageKey, JSON.stringify(exported));
    return key;
  },

  async getKeyFingerprint(key) {
    const raw = await crypto.subtle.exportKey('raw', key);
    const hash = await crypto.subtle.digest('SHA-256', raw);
    return Array.from(new Uint8Array(hash))
      .slice(0, 8)
      .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
      .join(':');
  },

  toBase64(buf) {
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  },

  fromBase64(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  },

  async encryptText(key, plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    return {
      iv: this.toBase64(iv),
      ciphertext: this.toBase64(cipher),
    };
  },

  async decryptText(key, ivB64, cipherB64) {
    const iv = new Uint8Array(this.fromBase64(ivB64));
    const cipher = this.fromBase64(cipherB64);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
    return new TextDecoder().decode(plain);
  },

  async encryptBytes(key, arrayBuffer) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, arrayBuffer);
    return {
      iv: this.toBase64(iv),
      data: cipher,
    };
  },

  async decryptBytes(key, ivB64, cipherBuffer) {
    const iv = new Uint8Array(this.fromBase64(ivB64));
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBuffer);
  },
};
