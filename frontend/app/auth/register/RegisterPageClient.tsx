'use client';

import { useState, useRef, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import { useAuth } from '@/contexts/AuthContext';
import { PASSWORD_HINT, validatePassword } from '@/lib/passwordRules';
import { safeReturnTo } from '@/lib/safeReturnTo';
import { setReturnPath } from '@/lib/returnPath';
import { Button, Input, PasswordInput, Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui';

export function RegisterPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { register } = useAuth();
  // A usable `from` (PRD 17, 9.5): remember it across verify -> login and stay on a "Check your email" state.
  // Without one, today's behaviour (router.push('/')) is unchanged.
  const fromParam = searchParams?.get('from') ?? null;
  const safeFrom = fromParam ? safeReturnTo(fromParam) : '/';
  const hasFrom = safeFrom !== '/';
  const [registered, setRegistered] = useState(false);
  useEffect(() => {
    if (hasFrom) setReturnPath(safeFrom);
  }, [hasFrom, safeFrom]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileInstance>(null);

  useEffect(() => {
    fetch('/api-proxy/settings-public/captcha')
      .then((r) => r.json())
      .then((data: { turnstile_site_key: string | null }) => {
        setTurnstileSiteKey(data.turnstile_site_key || null);
      })
      .catch(() => { /* CAPTCHA widget won't show if fetch fails */ });
  }, []);
  const [formData, setFormData] = useState({
    email: '',
    username: '',
    password: '',
    confirmPassword: '',
    firstName: '',
    lastName: '',
  });

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({
      ...prev,
      [e.target.name]: e.target.value,
    }));
    setError('');
  };

  const passwordMismatch =
    confirmTouched &&
    formData.confirmPassword.length > 0 &&
    formData.password !== formData.confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');

    if (formData.password !== formData.confirmPassword) {
      setError('Passwords do not match');
      setIsLoading(false);
      return;
    }

    const passwordError = validatePassword(formData.password);
    if (passwordError) {
      setError(passwordError);
      setIsLoading(false);
      return;
    }

    if (turnstileSiteKey && !captchaToken) {
      setError('Please complete the CAPTCHA verification.');
      setIsLoading(false);
      return;
    }

    try {
      await register({
        email: formData.email,
        username: formData.username,
        password: formData.password,
        firstName: formData.firstName || undefined,
        lastName: formData.lastName || undefined,
        captchaToken: captchaToken || undefined,
      });
      if (hasFrom) setRegistered(true);
      else router.push('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
      // Reset CAPTCHA so user can retry — tokens are single-use
      turnstileRef.current?.reset();
      setCaptchaToken('');
    } finally {
      setIsLoading(false);
    }
  };

  if (registered) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background px-4 py-8">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <Link href="/" className="text-2xl font-bold mb-4 inline-block">
              AECMS
            </Link>
            <CardTitle>Check your email</CardTitle>
            <CardDescription>Check your email to verify your account</CardDescription>
          </CardHeader>
          <CardContent className="text-center text-sm text-foreground/70">
            <p role="status">We sent a verification link to <strong>{formData.email}</strong>. Open it, then sign in and we will take you back to where you were.</p>
          </CardContent>
          <CardFooter className="flex flex-col gap-3">
            <Link href={`/auth/login?from=${encodeURIComponent(safeFrom)}`} className="w-full">
              <Button variant="outline" className="w-full">Go to sign in</Button>
            </Link>
          </CardFooter>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4 py-8">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <Link href="/" className="text-2xl font-bold mb-4 inline-block">
            AECMS
          </Link>
          <CardTitle>Create an account</CardTitle>
          <CardDescription>Sign up to start shopping and managing content</CardDescription>
        </CardHeader>

        <form onSubmit={handleSubmit}>
          <CardContent className="space-y-4">
            {error && (
              <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-red-500 text-sm">
                {error}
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

            <Input
              label="Username"
              type="text"
              name="username"
              placeholder="johndoe"
              value={formData.username}
              onChange={handleChange}
              required
              autoComplete="username"
              hint="3-30 characters, letters, numbers, underscores"
            />

            <div className="grid grid-cols-2 gap-3">
              <Input
                label="First Name"
                type="text"
                name="firstName"
                placeholder="John"
                value={formData.firstName}
                onChange={handleChange}
                autoComplete="given-name"
                hint="Optional"
              />
              <Input
                label="Last Name"
                type="text"
                name="lastName"
                placeholder="Doe"
                value={formData.lastName}
                onChange={handleChange}
                autoComplete="family-name"
              />
            </div>

            <PasswordInput
              label="Password"
              name="password"
              placeholder="Create a password"
              value={formData.password}
              onChange={handleChange}
              required
              autoComplete="new-password"
              hint={PASSWORD_HINT}
            />

            <PasswordInput
              label="Confirm Password"
              name="confirmPassword"
              placeholder="Confirm your password"
              value={formData.confirmPassword}
              onChange={handleChange}
              onBlur={() => setConfirmTouched(true)}
              required
              autoComplete="new-password"
              error={passwordMismatch ? 'Passwords do not match' : undefined}
            />

            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="rounded border-foreground/20 mt-0.5" required />
              <span className="text-foreground/70">
                I agree to the{' '}
                <Link href="/terms" className="text-foreground hover:underline">
                  Terms of Service
                </Link>{' '}
                and{' '}
                <Link href="/privacy" className="text-foreground hover:underline">
                  Privacy Policy
                </Link>
              </span>
            </label>

            {turnstileSiteKey && (
              <div className="flex justify-center">
                <Turnstile
                  ref={turnstileRef}
                  siteKey={turnstileSiteKey}
                  onSuccess={(token) => setCaptchaToken(token)}
                  onError={() => { setCaptchaToken(''); }}
                  onExpire={() => { setCaptchaToken(''); }}
                  options={{ theme: 'dark' }}
                />
              </div>
            )}
          </CardContent>

          <CardFooter className="flex flex-col gap-4">
            <Button type="submit" className="w-full" isLoading={isLoading}>
              Create Account
            </Button>

            <p className="text-center text-sm text-foreground/60">
              Already have an account?{' '}
              <Link href={hasFrom ? `/auth/login?from=${encodeURIComponent(safeFrom)}` : '/auth/login'} className="text-foreground font-medium hover:underline">
                Sign in
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
