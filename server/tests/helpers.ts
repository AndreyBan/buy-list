import PocketBase from 'pocketbase'
import { currentPb } from './setup'

export interface TestUser {
  id: string
  email: string
  client: PocketBase
}

/** Creates a user as superuser and returns a client authenticated as that user (via impersonate). */
export async function createUser(email: string, name = email.split('@')[0]): Promise<TestUser> {
  const pb = currentPb()
  const rec = await pb.superuser.collection('users').create({
    email,
    name,
    emailVisibility: true,
    verified: true,
    password: 'unused-password-123',
    passwordConfirm: 'unused-password-123',
  })
  const client = await pb.superuser.collection('users').impersonate(rec.id, 3600)
  client.autoCancellation(false)
  return { id: rec.id, email, client }
}
