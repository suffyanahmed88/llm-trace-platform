'use server';

import { redirect } from 'next/navigation';
import { findProject } from '@/lib/api';
import { createSession, deleteSession } from '@/lib/session';

export interface SignInState {
  error: string | null;
}

export async function signIn(_previous: SignInState, form: FormData): Promise<SignInState> {
  const value = form.get('apiKey');
  const apiKey = typeof value === 'string' ? value.trim() : '';
  if (!/^ltp_[\w-]{1,100}$/.test(apiKey)) {
    return { error: 'Enter a project API key. It starts with ltp_.' };
  }
  const project = await findProject(apiKey);
  if (!project.ok) {
    return {
      error:
        project.failure === 'unauthorized'
          ? 'This API key is not valid or has been revoked.'
          : project.message,
    };
  }
  await createSession(apiKey, project.data.name);
  redirect('/traces');
}

export async function signOut(): Promise<void> {
  await deleteSession();
  redirect('/login');
}
