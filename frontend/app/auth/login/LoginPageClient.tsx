'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import api, { getErrorMessage } from '@/lib/api';
import { safeReturnTo } from '@/lib/safeReturnTo';
import { clearReturnPath, consumeReturnPath } from '@/lib/returnPath';
import { Button, Input, PasswordInput, Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui';

export function LoginPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useAuth();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [showResend, setShowResend] = useState(false);
  const [resendStatus, setResendStatus] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [formData, setFormData] = useState({
    email: '',
    password: '',
  });

  const fromParam = searchParams?.get('from');
  const safeFrom = fromParam ? safeReturnTo(fromParam) : '/';
  const registerHref = safeFrom !== '/' ? `/auth/register?from=${encodeURIComponent(safeFrom)}` : '/auth/register';

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({
      ...prev,
      [e.target.name]: e.target.value,
    }));
    setError('');
    setShowResend(false);
    setResendStatus('idle');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');
    setShowResend(false);
    setResendStatus('idle');

    try {
      await login(formData);
      // A `from` is validated (open-redirect guard); without one the register -> verify return path is used.
      // Every successful customer login clears the stored key, so it can never redirect a later login.
      const from = searchParams?.get('from');
      const stored = consumeReturnPath();
      clearReturnPath();
      router.push(from ? safeReturnTo(from) : (stored ?? '/'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Login failed';
      setError(msg);
      if (msg.toLowerCase().includes('not verified')) {
        setShowResend(true);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleResend = async () => {
    setResendStatus('sending');
    try {
      await api.post('/auth/resend-verification', { email: formData.email });
    } catch {
      // endpoint returns a generic message even for unknown emails — always show success
    }
    setResendStatus('sent');
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <Link href="/" className="text-2xl font-bold mb-4 inline-block">
            AECMS
          </Link>
          <CardTitle>Welcome back</CardTitle>
          <CardDescription>Sign in to your account to continue</CardDescription>
        </CardHeader>

        <form onSubmit={handleSubmit}>
          <CardContent className="space-y-4">
            {error && (
              <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-red-500 text-sm">
                {error}
              </div>
            )}

            {showResend && (
              <div className="p-3 bg-foreground/5 border border-foreground/10 rounded-lg text-sm space-y-2">
                {resendStatus === 'sent' ? (
                  <p className="text-foreground/70">Check your inbox — a new verification link is on its way.</p>
                ) : (
                  <>
                    <p className="text-foreground/70">Need a new verification link?</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      isLoading={resendStatus === 'sending'}
                      onClick={handleResend}
                    >
                      Resend verification email
                    </Button>
                  </>
                )}
              </div>
            )}

            <Input
              label="Email"
              type="email"
              name="email"
              placeholder="you@example.com"
              value={formData.email}
              onChange={handleChange}
              required
              autoComplete="email"
            />

            <PasswordInput
              label="Password"
              name="password"
              placeholder="Enter your password"
              value={formData.password}
              onChange={handleChange}
              required
              autoComplete="current-password"
            />

            <div className="flex items-center justify-between text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" className="rounded border-foreground/20" />
                <span className="text-foreground/70">Remember me</span>
              </label>
              <Link href="/auth/forgot-password" className="text-foreground/70 hover:text-foreground">
                Forgot password?
              </Link>
            </div>
          </CardContent>

          <CardFooter className="flex flex-col gap-4">
            <Button type="submit" className="w-full" isLoading={isLoading}>
              Sign In
            </Button>

            <p className="text-center text-sm text-foreground/60">
              Don&apos;t have an account?{' '}
              <Link href={registerHref} className="text-foreground font-medium hover:underline">
                Sign up
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
