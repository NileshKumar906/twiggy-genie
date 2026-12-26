import { useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, MapPin } from 'lucide-react';
import { api, cities, diets, explain, label, type Profile } from './api.ts';
import { Bowl, Mark, Plate } from './art.tsx';

export function Auth({ onLogin, expired }: { onLogin: (email: string) => void; expired: string }) {
  const [signup, setSignup] = useState(false),
    [busy, setBusy] = useState(false),
    [show, setShow] = useState(false);
  const [error, setError] = useState(expired);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const user = await api<{ email: string }>(
        '/auth/' + (signup ? 'signup' : 'login'),
        Object.fromEntries(data),
      );
      onLogin(user.email);
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <section className="poster">
        <Mark />
        <div className="posterBody">
          <div className="stage">
            <div className="sun" />
            <Bowl large />
            <Plate />
            <Plate kind={1} />
          </div>
          <h1>
            Good food.
            <br />
            Less <em>guesswork.</em>
          </h1>
          <p>Tell Genie what sounds good. Find a meal that fits your taste, your budget and your day.</p>
        </div>
        <div className="checks" />
      </section>
      <section className="auth">
        <form onSubmit={submit}>
          <div className="mobileLogo">
            <Mark />
          </div>
          <h2>{signup ? 'Create your account' : 'Welcome back'}</h2>
          <p>
            {signup
              ? 'A few details, then let’s find your next meal.'
              : 'Sign in to pick up where you left off.'}
          </p>
          <label>
            Email address
            <input
              required
              type="email"
              name="email"
              maxLength={254}
              placeholder="you@example.com"
              autoComplete="email"
            />
          </label>
          <label>
            Password
            <span className="password">
              <input
                name="password"
                required
                minLength={12}
                maxLength={128}
                type={show ? 'text' : 'password'}
                placeholder={signup ? 'At least 12 characters' : 'Your password'}
                autoComplete={signup ? 'new-password' : 'current-password'}
              />
              <button
                type="button"
                className="icon"
                aria-label={show ? 'Hide password' : 'Show password'}
                onClick={() => setShow(!show)}
              >
                {show ? <EyeOff /> : <Eye />}
              </button>
            </span>
          </label>
          {error && <p role="alert">{error}</p>}
          <button className="primary" disabled={busy}>
            {busy ? 'One moment…' : signup ? 'Create account' : 'Sign in'} <ArrowRight />
          </button>
          <p className="switch">
            {signup ? 'Already have an account?' : 'New to Twiggy Genie?'}{' '}
            <button
              type="button"
              disabled={busy}
              className="link"
              onClick={() => {
                setSignup(!signup);
                setError('');
              }}
            >
              {signup ? 'Sign in' : 'Create account'}
            </button>
          </p>
          <small className="simulation">Simulated ordering · No payment or real delivery</small>
        </form>
      </section>
    </main>
  );
}

export function Preferences({ profile, save }: { profile: Profile | null; save: (p: Profile) => void }) {
  const [city, setCity] = useState(profile?.city ?? 'Bengaluru'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const [lat, lng] = profile?.city === city ? [profile.lat, profile.lng] : cities[city]!;
    setBusy(true);
    try {
      save(
        await api<Profile>(
          '/profile',
          {
            city,
            address: data.get('address'),
            lat,
            lng,
            diet: data.get('diet'),
            allergens: [
              ...data.getAll('exclude'),
              ...String(data.get('extra'))
                .split(',')
                .map((x) => x.trim())
                .filter(Boolean),
            ],
            defaultBudget: data.get('budget') ? Number(data.get('budget')) : null,
          },
          'PUT',
        ),
      );
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="prefs">
      <p>Saved for every order. Use chat or filters for one-off preferences.</p>
      <label>
        Delivery city
        <select value={city} onChange={(e) => setCity(e.target.value)}>
          {Object.keys(cities).map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        Delivery address
        <input
          required
          name="address"
          pattern=".*\S.*"
          placeholder="Flat, street and neighbourhood"
          maxLength={500}
          defaultValue={profile?.address}
        />
      </label>
      <small>
        <MapPin size={14} /> For this simulation, use a sample address. New locations use city-centre
        estimates.
      </small>
      <div className="pair">
        <label>
          Diet
          <select name="diet" required defaultValue={profile?.diet ?? ''}>
            <option value="" disabled>
              Choose diet
            </option>
            {Object.entries(diets).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Budget alert (₹)
          <input
            name="budget"
            type="number"
            min="1"
            max="2147483647"
            placeholder="Optional"
            defaultValue={profile?.defaultBudget ?? ''}
          />
        </label>
      </div>
      <fieldset>
        <legend>Exclude allergens</legend>
        {['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'].map((v) => (
          <label className="check" key={v}>
            <input type="checkbox" name="exclude" value={v} defaultChecked={profile?.allergens.includes(v)} />
            {label(v)}
          </label>
        ))}
      </fieldset>
      <label>
        Other exclusions
        <input
          name="extra"
          placeholder="Optional, comma separated"
          defaultValue={profile?.unsupportedAllergens.join(', ')}
        />
      </label>
      <small>
        Unverified exclusions can block ordering. Catalogue labels cannot guarantee ingredients or
        cross-contact safety.
      </small>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy}>
        {busy ? 'Saving…' : profile ? 'Save preferences' : 'Start exploring'} <ArrowRight />
      </button>
    </form>
  );
}
