import React from 'react';
import { useSession } from '../../api/auth';
import MobileLogin from './MobileLogin';

interface AuthGateProps {
  children: React.ReactNode;
}

/** Renders children only with a session; otherwise the sign-in screen. */
export default function AuthGate({ children }: AuthGateProps): React.ReactElement {
  const session = useSession();
  return session ? <>{children}</> : <MobileLogin />;
}
