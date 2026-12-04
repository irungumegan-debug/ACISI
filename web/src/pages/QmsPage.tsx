import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  BellRing,
  Languages,
  MessageSquareText,
  MonitorSmartphone,
  PlugZap,
  QrCode,
  Route,
  ShieldCheck,
  Smartphone,
  Star,
  Ticket,
  TriangleAlert,
} from 'lucide-react';
import { Watermark } from '../components/Watermark';

/** acisi.co.ke/qms: ACISI QMS, queue management on the patient's own phone. */

const STEPS = [
  { icon: QrCode, title: 'Scan and get a number', text: 'The patient scans the clinic’s QR poster, or the front desk issues a number for them.' },
  { icon: Smartphone, title: 'Follow it on the phone', text: 'Their number, and how many people are ahead, update on their own phone. No app to install.' },
  { icon: BellRing, title: 'Called to the right room', text: 'The phone shows where to go and they get an SMS. Staff send them on to the next room with one tap.' },
  { icon: Star, title: 'Rate the visit', text: 'At the end, the patient rates the visit in a minute. The clinic sees the results the same day.' },
];

const FEATURES = [
  { icon: PlugZap, title: 'Works next to your system', text: 'Already have a hospital system? Keep it. ACISI QMS only needs a phone number, not a file number.' },
  { icon: MonitorSmartphone, title: 'No TV screens or speakers', text: 'Patients see their place in line on their own phone, so there’s nothing to install on the wall.' },
  { icon: Route, title: 'Every room in the visit', text: 'Reception, triage, doctor, lab and back: each room has its own line, and patients move between them in order.' },
  { icon: Languages, title: 'English and Kiswahili', text: 'Patients switch language with one tap. The phone number is optional and deleted at the end of the day.' },
  { icon: BarChart3, title: 'Weekly wait-time report', text: 'Waiting and serving times for each room, the busiest hours, and how ratings change with the wait.' },
  { icon: TriangleAlert, title: 'Same-day alerts', text: 'A low rating or a worrying comment reaches the clinic the same day, so someone can follow up.' },
];

export function QmsPage() {
  return (
    <div className="home">
      <section className="hero" aria-labelledby="hero-title">
        <Watermark className="hero-watermark" />
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="pill">
              <Ticket size={15} aria-hidden /> ACISI QMS
            </p>
            <h1 id="hero-title" className="hero-title">
              <span>The queue,</span>
              <span className="gold-text">in their pocket.</span>
            </h1>
            <p className="hero-sub">
              Patients get a number on their own phone, see how many are ahead, and know exactly where to go when it&apos;s
              their turn. Your staff call the next patient with one tap.
            </p>
            <div className="hero-actions">
              <Link className="btn btn-gold btn-lg" to="/contact">
                Book a demo <ArrowRight size={18} aria-hidden />
              </Link>
              <a className="btn btn-ghost-light btn-lg" href="#how">
                How it works
              </a>
            </div>
          </div>
          <TicketPhone />
        </div>
      </section>

      <section id="how" className="band band-light" aria-labelledby="how-title">
        <div className="container">
          <div className="section-head" data-reveal>
            <p className="eyebrow">How it works</p>
            <h2 id="how-title" className="section-title">
              From the door to the doctor, <span className="gold-text-dark">without a crowd at the desk.</span>
            </h2>
          </div>
          <ol className="steps steps-light">
            {STEPS.map((step, i) => (
              <li key={step.title} className="step" data-reveal style={{ transitionDelay: `${i * 110}ms` }}>
                <span className="step-icon">
                  <step.icon size={24} aria-hidden />
                  <span className="step-num">{i + 1}</span>
                </span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="band band-navy" aria-labelledby="features-title">
        <div className="container">
          <div className="section-head" data-reveal>
            <p className="eyebrow">Why clinics choose it</p>
            <h2 id="features-title" className="section-title">
              Simple for patients. <span className="gold-text">Clear for managers.</span>
            </h2>
          </div>
          <div className="feature-grid">
            {FEATURES.map((f, i) => (
              <article key={f.title} className="feature" data-reveal style={{ transitionDelay: `${(i % 3) * 90}ms` }}>
                <span className="icon-circle tone-gold-dark">
                  <f.icon size={21} aria-hidden />
                </span>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="band band-light cta-wrap" aria-labelledby="cta-title">
        <div className="container">
          <div className="cta-band" data-reveal>
            <Watermark className="cta-watermark" />
            <div>
              <h2 id="cta-title">See ACISI QMS in your clinic.</h2>
              <p>We&apos;ll set up your rooms, print your QR poster and run a test morning with your staff.</p>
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
            <ShieldCheck size={15} aria-hidden /> SMS alerts currently go to Safaricom numbers. Every patient can follow
            their place on the phone screen, whatever their network.
          </p>
        </div>
      </section>
    </div>
  );
}

/** A phone showing a patient's live ticket, as the hero picture (decoration only). */
function TicketPhone() {
  return (
    <div className="ticket-phone-wrap" aria-hidden>
      <div className="ticket-phone">
        <div className="ticket-phone-notch" />
        <div className="ticket-screen">
          <p className="ticket-clinic">Your clinic</p>
          <div className="ticket-card">
            <p className="ticket-label">Your number</p>
            <p className="ticket-number">A-024</p>
            <p className="ticket-for">
              for <strong>Doctor</strong>
            </p>
            <div className="ticket-ahead">
              <span>3</span> people ahead of you
            </div>
            <p className="ticket-small">Stay close. This page updates by itself.</p>
          </div>
          <div className="ticket-card ticket-called">
            <p className="ticket-called-title">It is your turn</p>
            <p className="ticket-small">Please go to</p>
            <p className="ticket-room">Room 2</p>
          </div>
        </div>
      </div>
    </div>
  );
}
