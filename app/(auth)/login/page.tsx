import { Suspense } from 'react';
import LoginForm from './LoginForm';

/** Page de connexion unique (#483) : la destination est calculée après. */
export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}
