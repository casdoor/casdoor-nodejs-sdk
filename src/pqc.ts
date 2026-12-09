// Copyright 2026 The Casdoor Authors. All Rights Reserved.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import * as crypto from 'crypto'
import * as jwt from 'jsonwebtoken'
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa'

// the post-quantum (ML-DSA, RFC 9964) and composite ML-DSA (RFC 10073) algorithms Casdoor can sign JWT with
export type PqcJwtAlgorithm =
  | 'ML-DSA-44'
  | 'ML-DSA-65'
  | 'ML-DSA-87'
  | 'ML-DSA-44-ES256'
  | 'ML-DSA-65-ES256'
  | 'ML-DSA-65-ES384'
  | 'ML-DSA-87-ES384'
  | 'ML-DSA-44-Ed25519'

type MlDsaVerify = (
  publicKey: Uint8Array,
  msg: Uint8Array,
  sig: Uint8Array,
  ctx?: Uint8Array,
) => boolean

interface MlDsa {
  verify: MlDsaVerify
  publicKeySize: number
  signatureSize: number
}

const mlDsa44: MlDsa = {
  verify: ml_dsa44.verify as MlDsaVerify,
  publicKeySize: 1312,
  signatureSize: 2420,
}
const mlDsa65: MlDsa = {
  verify: ml_dsa65.verify as MlDsaVerify,
  publicKeySize: 1952,
  signatureSize: 3309,
}
const mlDsa87: MlDsa = {
  verify: ml_dsa87.verify as MlDsaVerify,
  publicKeySize: 2592,
  signatureSize: 4627,
}

interface Traditional {
  // the curve of the JWK, P-256, P-384 or Ed25519
  crv: string
  // the digest of ECDSA, null for Ed25519
  hash: string | null
  publicKeySize: number
}

const p256: Traditional = { crv: 'P-256', hash: 'sha256', publicKeySize: 65 }
const p384: Traditional = { crv: 'P-384', hash: 'sha384', publicKeySize: 97 }
const ed25519: Traditional = { crv: 'Ed25519', hash: null, publicKeySize: 32 }

interface PqcAlgorithmInfo {
  oid: string
  mlDsa: MlDsa
  traditional?: Traditional
  preHash?: string
  label?: string
}

const pqcAlgorithms: Record<PqcJwtAlgorithm, PqcAlgorithmInfo> = {
  'ML-DSA-44': { oid: '2.16.840.1.101.3.4.3.17', mlDsa: mlDsa44 },
  'ML-DSA-65': { oid: '2.16.840.1.101.3.4.3.18', mlDsa: mlDsa65 },
  'ML-DSA-87': { oid: '2.16.840.1.101.3.4.3.19', mlDsa: mlDsa87 },
  'ML-DSA-44-ES256': {
    oid: '1.3.6.1.5.5.7.6.40',
    mlDsa: mlDsa44,
    traditional: p256,
    preHash: 'sha256',
    label: 'COMPSIG-MLDSA44-ECDSA-P256-SHA256',
  },
  'ML-DSA-65-ES256': {
    oid: '1.3.6.1.5.5.7.6.45',
    mlDsa: mlDsa65,
    traditional: p256,
    preHash: 'sha512',
    label: 'COMPSIG-MLDSA65-ECDSA-P256-SHA512',
  },
  'ML-DSA-65-ES384': {
    oid: '1.3.6.1.5.5.7.6.46',
    mlDsa: mlDsa65,
    traditional: p384,
    preHash: 'sha512',
    label: 'COMPSIG-MLDSA65-ECDSA-P384-SHA512',
  },
  'ML-DSA-87-ES384': {
    oid: '1.3.6.1.5.5.7.6.49',
    mlDsa: mlDsa87,
    traditional: p384,
    preHash: 'sha512',
    label: 'COMPSIG-MLDSA87-ECDSA-P384-SHA512',
  },
  'ML-DSA-44-Ed25519': {
    oid: '1.3.6.1.5.5.7.6.39',
    mlDsa: mlDsa44,
    traditional: ed25519,
    preHash: 'sha512',
    label: 'COMPSIG-MLDSA44-Ed25519-SHA512',
  },
}

export const PqcJwtAlgorithms = Object.keys(pqcAlgorithms) as PqcJwtAlgorithm[]

const compositePrefix = Buffer.from('CompositeAlgorithmSignatures2025', 'ascii')

export function isPqcJwtAlgorithm(alg: unknown): alg is PqcJwtAlgorithm {
  return (
    typeof alg === 'string' &&
    Object.prototype.hasOwnProperty.call(pqcAlgorithms, alg)
  )
}

// getJwtHeaderAlgorithm returns the alg of a compact JWT's header, or undefined if the header can't be decoded
export function getJwtHeaderAlgorithm(token: string): unknown {
  const header = token.split('.')[0]
  try {
    return JSON.parse(Buffer.from(header, 'base64url').toString('utf8')).alg
  } catch (e) {
    return undefined
  }
}

interface Der {
  tag: number
  content: Buffer
  next: number
}

function readDer(buf: Buffer, offset: number): Der {
  if (offset + 2 > buf.length) {
    throw new Error('invalid DER')
  }
  const tag = buf[offset]
  let length = buf[offset + 1]
  let start = offset + 2
  if (length & 0x80) {
    const n = length & 0x7f
    if (n === 0 || n > 4 || start + n > buf.length) {
      throw new Error('invalid DER')
    }
    length = 0
    for (let i = 0; i < n; i++) {
      length = length * 256 + buf[start + i]
    }
    start += n
  }
  if (start + length > buf.length) {
    throw new Error('invalid DER')
  }
  return {
    tag,
    content: buf.subarray(start, start + length),
    next: start + length,
  }
}

function readDerChildren(content: Buffer): Der[] {
  const children: Der[] = []
  let offset = 0
  while (offset < content.length) {
    const child = readDer(content, offset)
    children.push(child)
    offset = child.next
  }
  return children
}

function decodeOid(content: Buffer): string {
  const arcs: number[] = []
  let value = 0
  for (const byte of content) {
    value = value * 128 + (byte & 0x7f)
    if (!(byte & 0x80)) {
      if (arcs.length === 0) {
        const first = value < 80 ? Math.floor(value / 40) : 2
        arcs.push(first, value - first * 40)
      } else {
        arcs.push(value)
      }
      value = 0
    }
  }
  return arcs.join('.')
}

// parsePublicKey returns the algorithm OID and the public key bytes of the SubjectPublicKeyInfo in a PEM certificate
// or public key. Node's X509Certificate doesn't know the ML-DSA and composite OIDs, so the DER is walked by hand.
function parsePublicKey(pem: string): { oid: string; key: Buffer } {
  const match = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(pem)
  if (!match) {
    throw new Error('invalid certificate')
  }
  const der = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')

  let spki: Der
  if (match[1] === 'PUBLIC KEY') {
    spki = readDer(der, 0)
  } else {
    // Certificate ::= SEQUENCE { tbsCertificate, ... }, tbsCertificate ::= SEQUENCE { [0] version OPTIONAL,
    // serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo, ... }
    const tbs = readDerChildren(
      readDerChildren(readDer(der, 0).content)[0].content,
    )
    const fields = tbs[0].tag === 0xa0 ? tbs.slice(1) : tbs
    spki = fields[5]
  }
  if (!spki || spki.tag !== 0x30) {
    throw new Error('invalid certificate')
  }

  const [algorithm, bitString] = readDerChildren(spki.content)
  const oid = readDerChildren(algorithm.content)[0]
  if (
    algorithm.tag !== 0x30 ||
    oid.tag !== 0x06 ||
    bitString.tag !== 0x03 ||
    bitString.content[0] !== 0
  ) {
    throw new Error('invalid certificate')
  }
  return { oid: decodeOid(oid.content), key: bitString.content.subarray(1) }
}

function createTraditionalKey(traditional: Traditional, key: Buffer) {
  if (traditional.hash === null) {
    return crypto.createPublicKey({
      key: { kty: 'OKP', crv: traditional.crv, x: key.toString('base64url') },
      format: 'jwk',
    })
  }

  if (key[0] !== 0x04) {
    throw new Error('invalid certificate')
  }
  const size = (key.length - 1) / 2
  return crypto.createPublicKey({
    key: {
      kty: 'EC',
      crv: traditional.crv,
      x: key.subarray(1, 1 + size).toString('base64url'),
      y: key.subarray(1 + size).toString('base64url'),
    },
    format: 'jwk',
  })
}

function verifySignature(
  info: PqcAlgorithmInfo,
  key: Buffer,
  message: Buffer,
  signature: Buffer,
): boolean {
  const { mlDsa, traditional } = info
  if (!traditional) {
    return (
      key.length === mlDsa.publicKeySize &&
      signature.length === mlDsa.signatureSize &&
      mlDsa.verify(key, message, signature)
    )
  }

  if (
    key.length !== mlDsa.publicKeySize + traditional.publicKeySize ||
    signature.length <= mlDsa.signatureSize
  ) {
    return false
  }

  // M' = Prefix || Label || len(ctx) = 0 || PH(M), and the ML-DSA part uses the label as its context string
  const label = Buffer.from(info.label as string, 'ascii')
  const digest = crypto
    .createHash(info.preHash as string)
    .update(message)
    .digest()
  const composite = Buffer.concat([
    compositePrefix,
    label,
    Buffer.from([0]),
    digest,
  ])

  const mlDsaKey = key.subarray(0, mlDsa.publicKeySize)
  const mlDsaSignature = signature.subarray(0, mlDsa.signatureSize)
  if (!mlDsa.verify(mlDsaKey, composite, mlDsaSignature, label)) {
    return false
  }

  // the ECDSA part is a DER signature, the Ed25519 part is the 64-byte signature
  const traditionalKey = createTraditionalKey(
    traditional,
    key.subarray(mlDsa.publicKeySize),
  )
  const traditionalSignature = signature.subarray(mlDsa.signatureSize)
  return crypto.verify(
    traditional.hash,
    composite,
    traditionalKey,
    traditionalSignature,
  )
}

// verifyPqcJwt verifies a JWT signed with an ML-DSA or composite ML-DSA algorithm, then checks its claims the same way
// jsonwebtoken does for the other algorithms
export function verifyPqcJwt(
  token: string,
  certificate: string,
  algorithms: string[],
  options: { audience?: string } = {},
): jwt.JwtPayload {
  const parts = token.split('.')
  if (parts.length !== 3) {
    throw new jwt.JsonWebTokenError('jwt malformed')
  }
  if (!parts[2]) {
    throw new jwt.JsonWebTokenError('jwt signature is required')
  }

  const alg = getJwtHeaderAlgorithm(token)
  if (!isPqcJwtAlgorithm(alg) || !algorithms.includes(alg)) {
    throw new jwt.JsonWebTokenError('invalid algorithm')
  }
  const info = pqcAlgorithms[alg]

  let publicKey: { oid: string; key: Buffer }
  try {
    publicKey = parsePublicKey(certificate)
  } catch (e) {
    throw new jwt.JsonWebTokenError('secret or public key must be provided')
  }
  if (publicKey.oid !== info.oid) {
    throw new jwt.JsonWebTokenError('invalid algorithm')
  }

  let valid: boolean
  try {
    valid = verifySignature(
      info,
      publicKey.key,
      Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'),
      Buffer.from(parts[2], 'base64url'),
    )
  } catch (e) {
    valid = false
  }
  if (!valid) {
    throw new jwt.JsonWebTokenError('invalid signature')
  }

  let payload: jwt.JwtPayload
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch (e) {
    throw new jwt.JsonWebTokenError('invalid token')
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new jwt.JsonWebTokenError('invalid token')
  }

  const now = Math.floor(Date.now() / 1000)
  if (typeof payload.nbf !== 'undefined') {
    if (typeof payload.nbf !== 'number') {
      throw new jwt.JsonWebTokenError('invalid nbf value')
    }
    if (payload.nbf > now) {
      throw new jwt.NotBeforeError(
        'jwt not active',
        new Date(payload.nbf * 1000),
      )
    }
  }
  if (typeof payload.exp !== 'undefined') {
    if (typeof payload.exp !== 'number') {
      throw new jwt.JsonWebTokenError('invalid exp value')
    }
    if (now >= payload.exp) {
      throw new jwt.TokenExpiredError(
        'jwt expired',
        new Date(payload.exp * 1000),
      )
    }
  }
  if (options.audience) {
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!audiences.includes(options.audience)) {
      throw new jwt.JsonWebTokenError(
        `jwt audience invalid. expected: ${options.audience}`,
      )
    }
  }
  return payload
}
