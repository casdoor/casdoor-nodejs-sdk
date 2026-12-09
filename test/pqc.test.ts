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
import * as fs from 'fs'
import * as path from 'path'
import * as jwt from 'jsonwebtoken'
import { Config, SDK } from '../src'

interface Vector {
  alg: string
  clientId: string
  certificate: string
  accessToken: string
  idToken: string
  tampered: string
}

// tokens issued by a local Casdoor with ML-DSA and composite ML-DSA certs, valid until 2036
const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'pqc-vectors.json'), 'utf8'),
) as {
  vectors: Vector[]
  otherMlDsa44Certificate: string
  otherMlDsa65Es256Certificate: string
}

const newSdk = (certificate: string, algorithms?: Config['algorithms']) =>
  new SDK({
    endpoint: 'http://localhost:8000',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    certificate,
    orgName: 'built-in',
    algorithms,
  })

describe('post-quantum JWT verification', () => {
  test.each(fixture.vectors.map((v) => [v.alg, v] as [string, Vector]))(
    '%s',
    (alg, v) => {
      const sdk = newSdk(v.certificate)
      for (const token of [v.accessToken, v.idToken]) {
        const user = sdk.parseJwtToken(token) as any
        expect(user.name).toBe('admin')
        expect(user.aud).toContain(v.clientId)
      }
      expect(() => sdk.parseJwtToken(v.tampered)).toThrow('invalid signature')
      expect(() => sdk.parseMcpIdentityToken(v.idToken, 'other')).toThrow(
        'jwt audience invalid',
      )
      expect(() =>
        newSdk(v.certificate, ['RS256']).parseJwtToken(v.accessToken),
      ).toThrow('invalid algorithm')
    },
  )

  test('refuses tokens verified with another key', () => {
    const byAlg = (alg: string) =>
      fixture.vectors.find((v) => v.alg === alg) as Vector
    const mlDsa44 = byAlg('ML-DSA-44')
    const mlDsa65Es256 = byAlg('ML-DSA-65-ES256')

    expect(() =>
      newSdk(fixture.otherMlDsa44Certificate).parseJwtToken(
        mlDsa44.accessToken,
      ),
    ).toThrow('invalid signature')
    expect(() =>
      newSdk(fixture.otherMlDsa65Es256Certificate).parseJwtToken(
        mlDsa65Es256.accessToken,
      ),
    ).toThrow('invalid signature')
    expect(() =>
      newSdk(mlDsa65Es256.certificate).parseJwtToken(mlDsa44.accessToken),
    ).toThrow('invalid algorithm')
  })

  test('keeps verifying RS256 tokens', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    })
    const token = jwt.sign({ name: 'admin' }, privateKey, {
      algorithm: 'RS256',
      expiresIn: 60,
    })
    const sdk = newSdk(
      publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    )
    expect((sdk.parseJwtToken(token) as any).name).toBe('admin')
  })
})
