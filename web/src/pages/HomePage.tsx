import { Link } from 'react-router-dom';
import { ArrowRight, Hospital, MessageSquareText, ShieldCheck, Ticket } from 'lucide-react';
import { LogoMark } from '../components/Logo';
import { Watermark } from '../components/Watermark';

/**
 * acisi.co.ke: the ACISI home page. ACISI is the company; its products
 * each have their own page (ACISI QMS, ACISI Healthcare).
 */

const PRODUCTS = [
  {
    to: '/qms',
    icon: Ticket,
    tone: 'teal',
    name: 'ACISI QMS',
    comingSoon: false,
    tagline: 'Queue management on the patient’s own phone.',
    text: 'Patients scan a QR code, get a number and follow their place in line on their phone. No TV screens, no paper tickets. Works next to the system your clinic already uses.',
    points: ['Numbers and live position on the phone', 'SMS when it’s their turn', 'Feedback and weekly wait-time reports'],
  },
  {
    to: '/healthcare',
    icon: Hospital,
    tone: 'gold',
    name: 'ACISI Healthcare',
    comingSoon: true,
    tagline: 'The whole clinic visit, on one record.',
    text: 'Check-in, the queue, doctor’s notes, prescriptions, lab results and payments, for patients, doctors and clinic staff, without the paper files.',
    points: ['Patients check in before they arrive', 'Notes and prescriptions typed, not written', 'Bills, payments and receipts at checkout'],
  },
] as const;

export function HomePage() {
  return (
    <div className="home">
      <section className="hero hero-brand" aria-labelledby="hero-title">
        <Watermark className="hero-watermark" />
        <div className="hero-brand-inner">
          <LogoMark size={92} title="" />
          <h1 id="hero-title" className="brand-title">
            ACISI
          </h1>
          <span className="gold-rule brand-rule" aria-hidden />
          <p className="brand-motto">Within reach.</p>
          <p className="hero-sub brand-sub">
            Software that brings people and the services they depend on closer together, starting with healthcare.
          </p>
          <div className="hero-actions brand-actions">
            <a className="btn btn-gold btn-lg" href="#products">
              Our products <ArrowRight size={18} aria-hidden />
            </a>
            <Link className="btn btn-ghost-light btn-lg" to="/contact">
              Talk to us
            </Link>
          </div>
        </div>
      </section>

      <section id="products" className="band band-light" aria-labelledby="products-title">
        <div className="container">
          <div className="section-head" data-reveal>
            <p className="eyebrow">Products</p>
            <h2 id="products-title" className="section-title">
              Two products. One ACISI.
            </h2>
            <p className="section-lede center-lede">Use one on its own, or both together.</p>
          </div>
          <div className="products">
            {PRODUCTS.map((p, i) => (
              <article key={p.name} className={`product-card tone-${p.tone}`} data-reveal style={{ transitionDelay: `${i * 110}ms` }}>
                <span className="audience-icon">
                  <p.icon size={26} aria-hidden />
                </span>
                <h3>{p.name}</h3>
                {p.comingSoon && <span className="coming-soon-badge">Coming soon</span>}
                <p className="product-tagline">{p.tagline}</p>
                <p className="product-text">{p.text}</p>
                <ul>
                  {p.points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
                <Link className="btn btn-navy product-link" to={p.to}>
                  Explore {p.name} <ArrowRight size={17} aria-hidden />
                </Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="band band-light band-tight cta-wrap" aria-labelledby="cta-title">
        <div className="container">
          <div className="cta-band" data-reveal>
            <Watermark className="cta-watermark" />
            <div>
              <h2 id="cta-title">Not sure which one you need?</h2>
              <p>Tell us how your clinic works today, and we&apos;ll show you the one that fits, using sample data.</p>
            </div>
            <div className="cta-actions">
              <Link className="btn btn-gold btn-lg" to="/contact">
                Book a demo <ArrowRight size={18} aria-hidden />
              </Link>
              <p className="cta-note">
                <MessageSquareText size={15} aria-hidden /> Or call +254 746 404 155
              </p>
            </div>
          </div>
          <p className="trust-note">
            <ShieldCheck size={15} aria-hidden /> ACISI makes software. It isn&apos;t a healthcare provider and doesn&apos;t
            give medical advice.
          </p>
        </div>
      </section>
    </div>
  );
}
