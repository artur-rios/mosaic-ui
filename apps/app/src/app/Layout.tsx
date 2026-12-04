import { Link, Outlet } from 'react-router';
import { useStore } from 'zustand';

import { SIGN_IN_PATH } from '../screens/SignInScreen';
import { parseThemePreference } from '../theme/theme';
import { useAppContext } from './context';
import { UpdateNotice } from './UpdateNotice';

/** The shell around every screen: the app's name, the theme choice and the screen itself. */
export function Layout() {
  const { stores } = useAppContext();
  const preference = useStore(stores.theme, (state) => state.preference);
  const choose = useStore(stores.theme, (state) => state.choose);

  return (
    <div className="shell">
      <header className="shell-header">
        <Link to="/" className="shell-title">
          Mosaic
        </Link>
        <Link to={SIGN_IN_PATH} className="shell-sign-in">
          Sign in
        </Link>
        <label className="shell-theme">
          Theme
          <select
            value={preference}
            onChange={(event) => {
              choose(parseThemePreference(event.target.value));
            }}
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </header>
      <UpdateNotice store={stores.update} />
      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  );
}
