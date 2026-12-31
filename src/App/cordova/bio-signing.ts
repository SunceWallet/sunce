/*
 * Signing with biometrics, see doc/sign-with-biometrics.md. The system only releases the sealing key after a biometric
 * check, and the key decrypts a second copy of the account's secret key. Neither key leaves this file.
 */

import { KeyStore } from "key-store"
import { nanoid } from "nanoid"
import { Keypair, Networks, Transaction } from "@stellar/stellar-sdk"
import { Messages } from "~shared/ipc"
import {
  BiometricCanceledError,
  BiometricFailedError,
  BiometricResetError,
  isBiometricResetError,
  WrongPasswordError
} from "~Generic/lib/errors"
import { loadBiometricSecret, storeBiometricSecret } from "./bio-auth"
import { expose } from "./ipc"

type WalletKeyStore = KeyStore<PrivateKeyData, PublicKeyData>

/** Has the secret keys of the accounts that can sign with biometrics, encrypted with the sealing key */
export type SealedKeyStore = WalletKeyStore

const sealingKeyLength = 32

export function registerBioSigningHandlers(sealedKeyStore: SealedKeyStore) {
  expose(Messages.EnableBiometricSigning, (_, keyStore, ...args) => enable(sealedKeyStore, keyStore, ...args))
  expose(Messages.DisableBiometricSigning, (_, keyStore, keyID) => deleteSealedCopy(sealedKeyStore, keyID))
  expose(Messages.SignWithBiometrics, (_, keyStore, ...args) => sign(sealedKeyStore, keyStore, ...args))
}

export function hasSealedCopy(sealedKeyStore: SealedKeyStore, keyID: string) {
  return sealedKeyStore.getKeyIDs().includes(keyID)
}

export async function deleteSealedCopy(sealedKeyStore: SealedKeyStore, keyID: string) {
  // Most accounts have none, and removeKey() would throw
  if (hasSealedCopy(sealedKeyStore, keyID)) {
    await sealedKeyStore.removeKey(keyID)
  }
}

async function enable(
  sealedKeyStore: SealedKeyStore,
  keyStore: WalletKeyStore,
  keyID: string,
  password: string,
  prompt: BiometricPromptTexts
) {
  let privateKeyData: PrivateKeyData
  try {
    privateKeyData = keyStore.getPrivateKeyData(keyID, password)
  } catch (error) {
    throw WrongPasswordError()
  }

  // A new key makes all other copies useless, so only if there are none or the old key is gone for sure
  const hasCopies = sealedKeyStore.getKeyIDs().length > 0
  const sealingKey = (hasCopies && (await loadSealingKeyIfNotReset(prompt))) || (await createSealingKey(prompt))
  await sealedKeyStore.saveKey(keyID, sealingKey, privateKeyData)
}

async function sign(
  sealedKeyStore: SealedKeyStore,
  keyStore: WalletKeyStore,
  keyID: string,
  transactionXDR: string,
  prompt: BiometricPromptTexts
) {
  const { publicKey, testnet } = keyStore.getPublicKeyData(keyID)
  const transaction = new Transaction(transactionXDR, testnet ? Networks.TESTNET : Networks.PUBLIC)

  if (!hasSealedCopy(sealedKeyStore, keyID)) {
    throw BiometricResetError()
  }

  try {
    const sealingKey = await loadSealingKey(prompt)
    transaction.sign(unseal(sealedKeyStore, keyID, sealingKey, publicKey))
  } catch (error) {
    if (isBiometricResetError(error)) {
      await deleteSealedCopy(sealedKeyStore, keyID)
    }
    throw error
  }
  return transaction.toEnvelope().toXDR("base64")
}

function unseal(sealedKeyStore: SealedKeyStore, keyID: string, sealingKey: string, publicKey: string) {
  let keypair: Keypair
  try {
    keypair = Keypair.fromSecret(sealedKeyStore.getPrivateKeyData(keyID, sealingKey).privateKey)
  } catch (error) {
    throw BiometricResetError()
  }
  // IDs of deleted accounts are used again
  if (keypair.publicKey() !== publicKey) {
    throw BiometricResetError()
  }
  return keypair
}

async function createSealingKey(prompt: BiometricPromptTexts) {
  const sealingKey = nanoid(sealingKeyLength)
  try {
    await storeBiometricSecret(sealingKey, prompt)
  } catch (error) {
    throw isCanceled(error) ? BiometricCanceledError() : BiometricFailedError()
  }
  if (device.platform === "iOS") {
    // iOS stores it without a check. Ask for the Face ID permission now, not at the first payment
    await loadSealingKey(prompt)
  }
  return sealingKey
}

async function loadSealingKeyIfNotReset(prompt: BiometricPromptTexts) {
  try {
    return await loadSealingKey(prompt)
  } catch (error) {
    if (isBiometricResetError(error)) {
      return undefined
    }
    throw error
  }
}

async function loadSealingKey(prompt: BiometricPromptTexts) {
  let sealingKey: unknown
  try {
    sealingKey = await loadBiometricSecret(prompt)
  } catch (error) {
    throw isCanceled(error) ? BiometricCanceledError() : isReset(error) ? BiometricResetError() : BiometricFailedError()
  }
  // On Android, the plugin can report success without the secret
  if (typeof sealingKey !== "string" || sealingKey.length !== sealingKeyLength) {
    throw BiometricFailedError()
  }
  return sealingKey
}

/** -108: dismissed, -109: PIN dismissed, 3: timeout of the prompt on Android */
function isCanceled(error: any) {
  return [-108, -109].includes(error?.code) || (device.platform === "Android" && error?.code === 3)
}

/**
 * Whether the system has no sealing key anymore. -113: no secret. After biometrics have changed, Android also sends
 * -100 (cannot be decrypted, as the plugin made a new key) and -106 (nothing enrolled anymore).
 */
function isReset(error: any) {
  return error?.code === -113 || (device.platform === "Android" && [-100, -106].includes(error?.code))
}
