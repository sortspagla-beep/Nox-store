import { auth } from './firebase';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  if (import.meta.env.DEV) {
    console.error('Firestore Error:', {
      operationType,
      path,
      isSignedIn: Boolean(auth.currentUser),
      error: rawMessage,
    });
  }
  if (rawMessage.toLowerCase().includes('permission')) {
    throw new Error('Firestore permission denied for this action.');
  }
  throw new Error(rawMessage || 'Firestore operation failed.');
}
