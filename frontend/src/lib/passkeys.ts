/**
 * Passkeys in the browser: turns the server's JSON options into what `navigator.credentials` wants, and the device's
 * answer back into JSON (all binary values are base64url).
 */

const dec = (s: string): ArrayBuffer => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer
}
const enc = (b: ArrayBuffer): string => {
  let s = ''
  for (const x of new Uint8Array(b)) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Passkeys need a browser that has them and a host name (not an IP address) on a secure connection. */
export const passkeysSupported = () =>
  typeof window !== 'undefined' &&
  !!window.PublicKeyCredential &&
  !!navigator.credentials &&
  window.isSecureContext &&
  !/^[\d.]+$/.test(location.hostname) &&
  !location.hostname.startsWith('[')

/** The person closed the browser's passkey prompt (or it timed out): not an error to show. */
export class PasskeyCancelled extends Error {}

interface Descriptor {
  type: 'public-key'
  id: string
}
export interface CreationOptions {
  rp: { id: string; name: string }
  user: { id: string; name: string; displayName: string }
  challenge: string
  pubKeyCredParams: PublicKeyCredentialParameters[]
  timeout?: number
  attestation?: AttestationConveyancePreference
  authenticatorSelection?: AuthenticatorSelectionCriteria
  excludeCredentials?: Descriptor[]
}
export interface RequestOptions {
  challenge: string
  rpId: string
  timeout?: number
  userVerification?: UserVerificationRequirement
  allowCredentials?: Descriptor[]
}

async function ask<T>(f: () => Promise<T | null>): Promise<T> {
  try {
    const r = await f()
    if (!r) throw new PasskeyCancelled()
    return r
  } catch (e) {
    // closed the prompt, no matching passkey, or it took too long
    if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')) throw new PasskeyCancelled()
    throw e
  }
}

/** Makes a passkey on this device: what the server needs to store it. */
export async function createPasskey(o: CreationOptions) {
  const cred = await ask(
    () =>
      navigator.credentials.create({
        publicKey: {
          rp: o.rp,
          user: { ...o.user, id: dec(o.user.id) },
          challenge: dec(o.challenge),
          pubKeyCredParams: o.pubKeyCredParams,
          timeout: o.timeout,
          attestation: o.attestation,
          authenticatorSelection: o.authenticatorSelection,
          excludeCredentials: (o.excludeCredentials ?? []).map((c) => ({ type: c.type, id: dec(c.id) })),
        },
      }) as Promise<PublicKeyCredential | null>,
  )
  const r = cred.response as AuthenticatorAttestationResponse
  return { id: enc(cred.rawId), response: { clientDataJSON: enc(r.clientDataJSON), attestationObject: enc(r.attestationObject) } }
}

/** Signs the server's challenge with a passkey on this device (the browser lists the ones for this site). */
export async function signWithPasskey(o: RequestOptions) {
  const cred = await ask(
    () =>
      navigator.credentials.get({
        publicKey: {
          challenge: dec(o.challenge),
          rpId: o.rpId,
          timeout: o.timeout,
          userVerification: o.userVerification,
          allowCredentials: (o.allowCredentials ?? []).map((c) => ({ type: c.type, id: dec(c.id) })),
        },
      }) as Promise<PublicKeyCredential | null>,
  )
  const r = cred.response as AuthenticatorAssertionResponse
  return {
    id: enc(cred.rawId),
    response: {
      clientDataJSON: enc(r.clientDataJSON),
      authenticatorData: enc(r.authenticatorData),
      signature: enc(r.signature),
      userHandle: r.userHandle ? enc(r.userHandle) : null,
    },
  }
}
