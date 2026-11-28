import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { CenteredCardLayout } from '@/components/centered-card-layout';
import { FormField } from '@/components/form-field';
import { PasswordInput } from '@/components/password-input';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { KeyRound } from '@/components/ui/icons';
import { setToken, useNeedsAuth } from '@/lib/auth';
import type { SlotNode } from '@/lib/utils';

const TOKEN_FORM_ID = 'token-gate-form';

/**
 * Shows the app, or a token-entry screen once any API call has come back 401.
 *
 * @returns The app, or the screen asking for the token.
 *
 * @remarks
 * Submitting stores the token in localStorage and refetches everything.
 */
export function TokenGate({
  contentSlot,
}: {
  /** The app, shown while no call has been refused. */
  contentSlot: SlotNode;
}) {
  const needsAuth = useNeedsAuth();
  const queryClient = useQueryClient();
  const [value, setValue] = useState('');

  if (!needsAuth) {
    return contentSlot;
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const token = value.trim();
    if (!token) {
      return;
    }
    setToken(token);
    setValue('');
    queryClient.invalidateQueries();
  };

  return (
    <CenteredCardLayout
      level={1}
      iconSlot={<KeyRound />}
      title="Authentication required"
      description={
        <>
          Enter the server token (from <Code>MCP_ZEROMEM_TOKEN</Code>).
        </>
      }
      contentSlot={
        <form id={TOKEN_FORM_ID} onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FormField
            label="Token"
            controlSlot={
              <PasswordInput
                showLabel="Show token"
                hideLabel="Hide token"
                autoFocus
                autoComplete="current-password"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder="Bearer token"
              />
            }
          />
        </form>
      }
      footerActionsSlot={<Button type="submit" form={TOKEN_FORM_ID} disabled={!value.trim()} content="Unlock" />}
    />
  );
}
