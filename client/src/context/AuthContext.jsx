import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { clearBrowserTelegramState } from '../telegram/browserClient';
import { clearBrowserStreamCaches } from '../telegram/browserStream';

const AuthContext = createContext(null);
const CACHED_USER_KEY = 'td_cached_user';

function readCachedUser() {
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.id ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedUser(u) {
  try {
    if (u && u.id) {
      localStorage.setItem(CACHED_USER_KEY, JSON.stringify(u));
    } else {
      localStorage.removeItem(CACHED_USER_KEY);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function AuthProvider({ children }) {
  const [user, setUserState] = useState(() => readCachedUser());
  const [loading, setLoading] = useState(() => !readCachedUser());

  const setUser = useCallback((nextUser) => {
    setUserState((prev) => {
      const resolved = typeof nextUser === 'function' ? nextUser(prev) : nextUser;
      writeCachedUser(resolved || null);
      return resolved || null;
    });
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch('/auth/me');
      const resolvedUser = data.user || null;
      setUser(resolvedUser);
      return resolvedUser;
    } catch {
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [setUser]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    clearBrowserTelegramState();
    clearBrowserStreamCaches();
    setUser(null);
  }, [setUser]);

  return (
    <AuthContext.Provider value={{ user, setUser, loading, refreshUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
