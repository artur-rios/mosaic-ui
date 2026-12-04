import type { RouteObject } from 'react-router';

import { HomeScreen } from '../screens/HomeScreen';
import { InvitationScreen, VAULT_SETUP_PATH } from '../screens/InvitationScreen';
import { NotFoundScreen } from '../screens/NotFoundScreen';
import { ResetPasswordScreen } from '../screens/ResetPasswordScreen';
import { SIGN_IN_PATH, SignInScreen, UNLOCK_VAULT_PATH } from '../screens/SignInScreen';
import { UnlockVaultScreen } from '../screens/UnlockVaultScreen';
import { VaultSetupScreen } from '../screens/VaultSetupScreen';
import { useAppContext } from './context';
import { Layout } from './Layout';

/** The paths Heimdall's emails open (IR-18), which its scope's link bases name (mosaic-api's README). */
export const RESET_PASSWORD_PATH = '/reset-password';
export const INVITATION_PATH = '/invitation';

function HomeRoute() {
  const { version, stores } = useAppContext();
  return <HomeScreen version={version} store={stores.home} />;
}

function InvitationRoute() {
  const { stores } = useAppContext();
  return <InvitationScreen store={stores.registration} />;
}

function SignInRoute() {
  const { stores } = useAppContext();
  return <SignInScreen store={stores.signIn} />;
}

/** The app's routes: the same in a browser and in the Tauri shell. */
export const appRoutes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { index: true, element: <HomeRoute /> },
      { path: RESET_PASSWORD_PATH, element: <ResetPasswordScreen /> },
      { path: INVITATION_PATH, element: <InvitationRoute /> },
      { path: SIGN_IN_PATH, element: <SignInRoute /> },
      { path: VAULT_SETUP_PATH, element: <VaultSetupScreen /> },
      { path: UNLOCK_VAULT_PATH, element: <UnlockVaultScreen /> },
      { path: '*', element: <NotFoundScreen /> },
    ],
  },
];
