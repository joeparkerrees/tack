const plans = [
  { name: 'Starter', price: 12, blurb: 'For one person shipping side projects.', features: ['3 projects', 'Basic analytics', 'Email support'] },
  { name: 'Studio', price: 48, blurb: 'For small teams who review work together.', features: ['Unlimited projects', 'Shared notes', 'Priority support'], featured: true },
  { name: 'Agency', price: 120, blurb: 'For agencies running many clients at once.', features: ['Client workspaces', 'SSO', 'Dedicated contact'] },
]

export function App() {
  return (
    <main className="page">
      <Header />
      <section className="hero">
        <h1 className="hero-title">Feedback that lands on the code</h1>
        <p className="hero-sub">Pin a note to any element and your agent gets the file, the line and the styles.</p>
        <div className="hero-actions">
          <button className="btn primary">Start free</button>
          <button className="btn">See how it works</button>
        </div>
      </section>
      <section className="plans">
        {plans.map((p) => (
          <PlanCard key={p.name} plan={p} />
        ))}
      </section>
    </main>
  )
}

function Header() {
  return (
    <header className="header">
      <div className="logo">Tack</div>
      <nav className="nav">
        <a href="#">Product</a>
        <a href="#">Pricing</a>
        <a href="#">Docs</a>
      </nav>
    </header>
  )
}

const PlanCard = ({ plan }) => (
  <article className={`card${plan.featured ? ' featured' : ''}`}>
    <h2 className="card-name">{plan.name}</h2>
    <p className="card-price">
      <span className="amount">${plan.price}</span>
      <span className="per">/month</span>
    </p>
    <p className="card-blurb">{plan.blurb}</p>
    <ul className="card-features">
      {plan.features.map((f) => (
        <li key={f}>{f}</li>
      ))}
    </ul>
    <button className={`btn${plan.featured ? ' primary' : ''}`}>Choose {plan.name}</button>
  </article>
)
