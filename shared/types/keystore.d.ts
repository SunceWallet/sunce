declare interface PublicKeyData {
  /** Set by the platform when reading. Never used from the saved data */
  biometricSigning?: boolean
  cosignerOf?: string
  name: string
  password: boolean
  publicKey: string
  testnet: boolean
}

declare interface PrivateKeyData {
  privateKey: string
}
