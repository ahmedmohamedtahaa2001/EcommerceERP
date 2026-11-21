import { useEffect, useState } from 'react';

export interface User {
  id: string;
  email: string;
  name?: string;
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // TODO: Implement authentication
    setLoading(false);
  }, []);

  return {
    user,
    loading,
    error,
    isAuthenticated: !!user,
  };
}
