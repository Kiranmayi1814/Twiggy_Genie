import {
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  MapPin,
  ShieldCheck,
  Sparkles,
  Store,
  User as UserIcon,
} from 'lucide-react';
import { useState } from 'react';
import { apiFetch, type User } from './api';

interface AuthPageProps {
  onAuthenticated: (token: string, user: User, remember: boolean) => void;
}

function getPasswordChecks(pw: string) {
  return {
    length: pw.length >= 8,
    upper: /[A-Z]/.test(pw),
    lower: /[a-z]/.test(pw),
    number: /\d/.test(pw),
    special: /[^A-Za-z0-9]/.test(pw),
  };
}

function getPasswordStrength(pw: string): { label: string; score: number; color: string } {
  if (!pw) return { label: '', score: 0, color: 'transparent' };
  const c = getPasswordChecks(pw);
  const passed = [c.length, c.upper, c.lower, c.number, c.special].filter(Boolean).length;
  if (passed <= 2) return { label: 'Weak', score: 33, color: '#ef4444' };
  if (passed <= 4) return { label: 'Medium', score: 66, color: '#f59e0b' };
  return { label: 'Strong', score: 100, color: '#15803d' };
}

export default function AuthPage({ onAuthenticated }: AuthPageProps) {
  const [mode, setMode] = useState<'login' | 'signup' | 'forgot'>('login');
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [error, setError] = useState('');

  // Login / Forgot fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Signup fields
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [role, setRole] = useState<'customer' | 'restaurant'>('customer');
  const [restaurantId, setRestaurantId] = useState('R001');

  const pwStrength = getPasswordStrength(password);

  const switchMode = (next: 'login' | 'signup' | 'forgot') => {
    setMode(next);
    setError('');
    setSuccessMsg('');
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    const trimmedEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 4) {
      setError('Please enter your password.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ user: User; token: string }>('/api/auth/login', null, {
        method: 'POST',
        body: JSON.stringify({ email: trimmedEmail, password }),
      });
      if (role === 'restaurant' && res.user.role !== 'restaurant') {
        setError('This is a Customer account. Switch to Customer login or create a Restaurant Owner account.');
        return;
      }
      if (role === 'customer' && res.user.role === 'restaurant') {
        setError('This is a Restaurant Owner account. Please switch to Restaurant Owner login.');
        return;
      }
      setSuccessMsg(
        res.user.role === 'restaurant'
          ? 'Welcome back! Opening Restaurant Dashboard...'
          : 'Welcome back! Opening Twiggy Genie...'
      );
      setTimeout(() => onAuthenticated(res.token, res.user, remember), 280);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const cleanPhone = phone.replace(/\D/g, '');

    if (trimmedName.length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (cleanPhone.length < 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    const pwChecks = getPasswordChecks(password);
    const missingPw: string[] = [];
    if (!pwChecks.length) missingPw.push('at least 8 characters');
    if (!pwChecks.upper) missingPw.push('an uppercase letter (A-Z)');
    if (!pwChecks.lower) missingPw.push('a lowercase letter (a-z)');
    if (!pwChecks.number) missingPw.push('a number (0-9)');
    if (!pwChecks.special) missingPw.push('a special character (@, #, $, %, &, !)');
    if (missingPw.length > 0) {
      setError(`Password must contain ${missingPw.join(', ')}. Example: Kiran@2027`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!acceptedTerms) {
      setError('Please accept the Terms and Conditions to continue.');
      return;
    }
    if (role === 'restaurant' && !restaurantId.trim()) {
      setError('Please enter your Restaurant ID (e.g. R001).');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{ user: User; token: string }>('/api/auth/signup', null, {
        method: 'POST',
        body: JSON.stringify({
          name: trimmedName,
          email: trimmedEmail,
          phone: phone.trim(),
          password,
          role,
          restaurant_id: role === 'restaurant' ? restaurantId.trim().toUpperCase() : undefined,
        }),
      });
      setSuccessMsg('Account created! Welcome to Twiggy Genie...');
      setTimeout(() => onAuthenticated(res.token, res.user, true), 400);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create account.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgot = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const trimmedEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError('Please enter the email address linked to your account.');
      return;
    }
    setSuccessMsg(
      'Password reset emails are not configured on this local server. Please contact support or create a new account.'
    );
  };

  const handleGuestDemo = async () => {
    setError('');
    setLoading(true);
    try {
      const savedGuestToken = localStorage.getItem('twiggy_guest_token');
      if (savedGuestToken) {
        try {
          const me = await apiFetch<{ user: User }>('/api/auth/me', savedGuestToken);
          onAuthenticated(savedGuestToken, me.user, true);
          return;
        } catch {
          localStorage.removeItem('twiggy_guest_token');
        }
      }
      const res = await apiFetch<{ user: User; token: string }>('/api/eval/token', null, {
        method: 'POST',
        body: JSON.stringify({
          diet: 'veg',
          allergens: ['peanut'],
          city: 'Bengaluru',
          budget: 500,
          name: 'Guest Foodie',
        }),
      });
      localStorage.setItem('twiggy_guest_token', res.token);
      onAuthenticated(res.token, res.user, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start guest session.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tg-auth-shell">
      {/* Subtle animated ambient background orbs */}
      <div className="tg-orb tg-orb-1" aria-hidden="true" />
      <div className="tg-orb tg-orb-2" aria-hidden="true" />
      <div className="tg-orb tg-orb-3" aria-hidden="true" />

      <div className="tg-auth-card">
        {/* LEFT: Clean Editorial Showcase */}
        <div className="tg-auth-showcase">
          <div className="tg-brand-row">
            <div className="sidebar-brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path
                  d="M4 16H20C20 11.58 16.42 8 12 8C7.58 8 4 11.58 4 16Z"
                  fill="#ffffff"
                />
                <rect x="3" y="17.2" width="18" height="2.2" rx="1.1" fill="#ffffff" />
                <circle cx="12" cy="5.5" r="1.6" fill="#fef08a" />
              </svg>
            </div>
            <div>
              <div className="tg-logo-name">Twiggy Genie</div>
              <div className="tg-logo-tag">Fresh Food Delivery</div>
            </div>
          </div>

          <div className="tg-showcase-copy">
            <h1>
              Crave it. Order it. <span className="tg-gradient-text">Delivered.</span>
            </h1>
            <p>
              Fresh meals from your favourite kitchens, tailored to your diet, allergies, and budget — with live order updates from kitchen to doorstep.
            </p>
          </div>

          <div className="tg-stats-row">
            <div className="tg-stat-pill">
              <strong>Fresh</strong>
              <span>Daily Meals</span>
            </div>
            <div className="tg-stat-pill">
              <strong>Live</strong>
              <span>Order Status</span>
            </div>
            <div className="tg-stat-pill">
              <strong>Safe</strong>
              <span>Diet Filters</span>
            </div>
          </div>

          <div className="tg-showcase-trust">
            <span>
              <ShieldCheck size={14} color="#15803d" /> Diet-Safe Filtering
            </span>
            <span>
              <Clock size={14} color="#ea580c" /> Restaurant Verified
            </span>
            <span>
              <Lock size={14} color="#7c3aed" /> Secure Checkout
            </span>
          </div>
        </div>

        {/* RIGHT: Crisp White Interactive Auth Form */}
        <div className="tg-auth-form-col">
          {mode !== 'forgot' && (
            <div className="tg-segmented">
              <button
                type="button"
                className={mode === 'login' ? 'active' : ''}
                onClick={() => switchMode('login')}
              >
                Sign In
              </button>
              <button
                type="button"
                className={mode === 'signup' ? 'active' : ''}
                onClick={() => switchMode('signup')}
              >
                Create Account
              </button>
            </div>
          )}

          {mode === 'login' && (
            <div className="tg-form-fade" key="login">
              <div className="tg-form-head">
                <h2>{role === 'restaurant' ? 'Restaurant Owner Login' : 'Welcome back'}</h2>
                <p>
                  {role === 'restaurant'
                    ? 'Sign in to accept incoming orders and update kitchen status.'
                    : 'Sign in to explore restaurants, place orders, and track delivery.'}
                </p>
              </div>

              <div className="tg-role-row">
                <button
                  type="button"
                  className={role === 'customer' ? 'active' : ''}
                  onClick={() => {
                    setRole('customer');
                    setError('');
                  }}
                >
                  <UserIcon size={14} /> Customer
                </button>
                <button
                  type="button"
                  className={role === 'restaurant' ? 'active' : ''}
                  onClick={() => {
                    setRole('restaurant');
                    setError('');
                  }}
                >
                  <Store size={14} /> Restaurant Owner
                </button>
              </div>

              <form onSubmit={handleLogin} className="tg-form" noValidate>
                <div className="tg-field">
                  <label>Email address</label>
                  <input
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    required
                  />
                </div>

                <div className="tg-field">
                  <div className="tg-label-row">
                    <label>Password</label>
                    <button
                      type="button"
                      className="tg-link-inline"
                      onClick={() => switchMode('forgot')}
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="tg-input-rel">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      placeholder="Enter your password"
                      style={{ paddingRight: 40 }}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      required
                    />
                    <button
                      type="button"
                      className="tg-eye-btn"
                      onClick={() => setShowPassword((s) => !s)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <label className="tg-check-row">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                  />
                  <span>Keep me signed in</span>
                </label>

                {error && <div className="tg-alert error">{error}</div>}
                {successMsg && (
                  <div className="tg-alert success">
                    <CheckCircle2 size={15} /> {successMsg}
                  </div>
                )}

                <button type="submit" className="tg-btn-primary" disabled={loading}>
                  {loading
                    ? <Loader2 size={17} className="spin" />
                    : role === 'restaurant'
                    ? 'Sign In to Restaurant Dashboard'
                    : 'Sign In to Twiggy Genie'}
                </button>
              </form>

              {role === 'customer' ? (
                <>
                  <div className="tg-divider">or</div>
                  <button
                    type="button"
                    className="tg-btn-guest"
                    disabled={loading}
                    onClick={handleGuestDemo}
                  >
                    <Sparkles size={15} color="#7c3aed" /> Try Instant Guest Demo (Bengaluru · Veg)
                  </button>
                </>
              ) : (
                <div style={{ fontSize: 12, color: '#64748b', background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 10, padding: '9px 12px', textAlign: 'center' }}>
                  New restaurant partner? Switch to <strong>Create Account</strong> and select <strong>Restaurant</strong> with your Restaurant ID (e.g. R001).
                </div>
              )}

              <div className="tg-city-hint">
                <MapPin size={12} /> Bengaluru · Mumbai · Delhi · Hyderabad · Chennai · Pune
              </div>
            </div>
          )}

          {mode === 'signup' && (
            <div className="tg-form-fade" key="signup">
              <div className="tg-form-head">
                <h2>Create your account</h2>
                <p>Join Twiggy Genie for personalized, allergy-safe food ordering.</p>
              </div>

              <div className="tg-role-row">
                <button
                  type="button"
                  className={role === 'customer' ? 'active' : ''}
                  onClick={() => setRole('customer')}
                >
                  <UserIcon size={14} /> Customer
                </button>
                <button
                  type="button"
                  className={role === 'restaurant' ? 'active' : ''}
                  onClick={() => setRole('restaurant')}
                >
                  <Store size={14} /> Restaurant
                </button>
              </div>

              <form onSubmit={handleSignup} className="tg-form" noValidate>
                {role === 'restaurant' && (
                  <div className="tg-field">
                    <label>Restaurant ID</label>
                    <input
                      placeholder="e.g. R001"
                      value={restaurantId}
                      onChange={(e) => setRestaurantId(e.target.value.toUpperCase())}
                      required
                    />
                  </div>
                )}

                <div className="tg-field">
                  <label>Full name</label>
                  <input
                    placeholder="Enter your name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    required
                  />
                </div>

                <div className="tg-field-grid">
                  <div className="tg-field">
                    <label>Email</label>
                    <input
                      type="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      autoComplete="email"
                      required
                    />
                  </div>
                  <div className="tg-field">
                    <label>Mobile number</label>
                    <input
                      type="tel"
                      placeholder="10-digit number"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      autoComplete="tel"
                      required
                    />
                  </div>
                </div>

                <div className="tg-field">
                  <label>Password</label>
                  <div className="tg-input-rel">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      placeholder="Strong password (e.g. Kiran@2027)"
                      style={{ paddingRight: 40 }}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      required
                    />
                    <button
                      type="button"
                      className="tg-eye-btn"
                      onClick={() => setShowPassword((s) => !s)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  {password && (
                    <div className="tg-strength">
                      <div className="tg-strength-bar-bg">
                        <div
                          className="tg-strength-bar-fill"
                          style={{ width: `${pwStrength.score}%`, background: pwStrength.color }}
                        />
                      </div>
                      <span style={{ color: pwStrength.color }}>{pwStrength.label}</span>
                    </div>
                  )}
                </div>

                <div className="tg-field">
                  <label>Confirm password</label>
                  <div className="tg-input-rel">
                    <input
                      type={showConfirm ? 'text' : 'password'}
                      placeholder="Re-enter password"
                      style={{ paddingRight: 40 }}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      required
                    />
                    <button
                      type="button"
                      className="tg-eye-btn"
                      onClick={() => setShowConfirm((s) => !s)}
                      aria-label={showConfirm ? 'Hide password' : 'Show password'}
                    >
                      {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <label className="tg-check-row">
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => setAcceptedTerms(e.target.checked)}
                  />
                  <span>I agree to the Terms &amp; Conditions</span>
                </label>

                {error && <div className="tg-alert error">{error}</div>}
                {successMsg && (
                  <div className="tg-alert success">
                    <CheckCircle2 size={15} /> {successMsg}
                  </div>
                )}

                <button type="submit" className="tg-btn-primary" disabled={loading}>
                  {loading ? <Loader2 size={17} className="spin" /> : 'Create Account'}
                </button>
              </form>
            </div>
          )}

          {mode === 'forgot' && (
            <div className="tg-form-fade" key="forgot">
              <div className="tg-form-head">
                <h2>Reset your password</h2>
                <p>Enter the email address linked to your account.</p>
              </div>
              <form onSubmit={handleForgot} className="tg-form" noValidate>
                <div className="tg-field">
                  <label>Email address</label>
                  <input
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>
                {error && <div className="tg-alert error">{error}</div>}
                {successMsg && <div className="tg-alert info">{successMsg}</div>}
                <button type="submit" className="tg-btn-primary">
                  Check Recovery Options
                </button>
                <button
                  type="button"
                  className="tg-btn-guest"
                  onClick={() => switchMode('login')}
                >
                  Back to Sign In
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
