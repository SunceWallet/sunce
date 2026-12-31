import { KeyStore } from "key-store"
import { Transaction, Keypair, Networks } from "@stellar/stellar-sdk"
import { Messages } from "~shared/ipc"
import { WrongPasswordError } from "~Generic/lib/errors"
import { deleteSealedCopy, hasSealedCopy, SealedKeyStore } from "./bio-signing"
import { CommandHandlers, expose } from "./ipc"

const getCommandHandlers = (sealedKeyStore: SealedKeyStore): CommandHandlers => ({
  [Messages.GetKeyIDs]: respondWithKeyIDs,
  [Messages.GetPublicKeyData]: respondWithPublicKeyData.bind(null, sealedKeyStore),
  [Messages.GetPrivateKeyData]: respondWithPrivateKeyData,
  [Messages.SaveKey]: saveKey.bind(null, sealedKeyStore),
  [Messages.SavePublicKeyData]: savePublicKeyData,
  [Messages.SignTransaction]: respondWithSignedTransaction,
  [Messages.RemoveKey]: removeKey.bind(null, sealedKeyStore)
})

export function registerKeyStoreCommandHandlers(sealedKeyStore: SealedKeyStore) {
  const commandHandlers = getCommandHandlers(sealedKeyStore)
  Object.keys(commandHandlers).forEach(key => {
    const messageType = key as keyof typeof IPC.Messages
    const commandHandler = commandHandlers[messageType]
    if (commandHandler) {
      expose(messageType, commandHandler)
    }
  })
}

async function respondWithKeyIDs(
  secureStorage: CordovaSecureStorage,
  keyStore: KeyStore<PrivateKeyData, PublicKeyData>
) {
  const keyIDs = keyStore.getKeyIDs()
  return keyIDs
}

async function respondWithPublicKeyData(
  sealedKeyStore: SealedKeyStore,
  secureStorage: CordovaSecureStorage,
  keyStore: KeyStore<PrivateKeyData, PublicKeyData>,
  keyID: string
) {
  const publicKeyData = keyStore.getPublicKeyData(keyID)
  return { ...publicKeyData, biometricSigning: hasSealedCopy(sealedKeyStore, keyID) }
}

async function respondWithPrivateKeyData(
  secureStorage: CordovaSecureStorage,
  keyStore: KeyStore<PrivateKeyData, PublicKeyData>,
  keyID: string,
  password: string
) {
  const privateKeyData = keyStore.getPrivateKeyData(keyID, password)
  return privateKeyData
}

async function saveKey(
  sealedKeyStore: SealedKeyStore,
  secureStorage: CordovaSecureStorage,
  keyStore: KeyStore<PrivateKeyData, PublicKeyData>,
  keyID: string,
  password: string,
  privateData: PrivateKeyData,
  publicData?: PublicKeyData
) {
  if (!publicData?.password) {
    await deleteSealedCopy(sealedKeyStore, keyID)
  }
  return keyStore.saveKey(keyID, password, privateData, publicData)
}

async function savePublicKeyData(
  secureStorage: CordovaSecureStorage,
  keyStore: KeyStore<PrivateKeyData, PublicKeyData>,
  keyID: string,
  publicData: PublicKeyData
) {
  return keyStore.savePublicKeyData(keyID, publicData)
}

async function removeKey(
  sealedKeyStore: SealedKeyStore,
  secureStorage: CordovaSecureStorage,
  keyStore: KeyStore<PrivateKeyData, PublicKeyData>,
  keyID: string
) {
  // First, as the ID can be used again. The copy must not outlive the account
  await deleteSealedCopy(sealedKeyStore, keyID)
  return keyStore.removeKey(keyID)
}

async function respondWithSignedTransaction(
  secureStorage: CordovaSecureStorage,
  keyStore: KeyStore<PrivateKeyData, PublicKeyData>,
  internalAccountID: string,
  transactionXDR: string,
  password: string
) {
  try {
    const account = keyStore.getPublicKeyData(internalAccountID)
    const networkPassphrase = account.testnet ? Networks.TESTNET : Networks.PUBLIC
    const transaction = new Transaction(transactionXDR, networkPassphrase)

    const privateKey = keyStore.getPrivateKeyData(internalAccountID, password).privateKey

    transaction.sign(Keypair.fromSecret(privateKey))

    return transaction
      .toEnvelope()
      .toXDR()
      .toString("base64")
  } catch (error) {
    throw WrongPasswordError()
  }
}
