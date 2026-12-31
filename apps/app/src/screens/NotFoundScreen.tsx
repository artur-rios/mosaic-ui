import { Link } from 'react-router';

export function NotFoundScreen() {
  return (
    <section className="screen-steps screen-card">
      <h1>This page does not exist</h1>
      <p>
        <Link to="/">Go to the home screen</Link>
      </p>
    </section>
  );
}
