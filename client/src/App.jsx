import React, { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider, useToast } from './context/ToastContext';
import { UploadProvider } from './context/UploadContext';
import { apiFetch } from './api/client';
import LandingPage from './pages/LandingPage';
import AuthPage from './pages/AuthPage';
import WorkspacePage from './pages/WorkspacePage';
import SettingsPage from './pages/SettingsPage';
import ShareViewPage from './pages/ShareViewPage';
import AndroidApkPage from './pages/AndroidApkPage';
import ComparePage from './pages/ComparePage';
import LegalPage from './pages/LegalPage';
import { isNativeApp } from './utils/nativeBridge';

function HomeRoute() {
  const { user, loading } = useAuth();
  if (user) {
    return <Navigate to="/drive" replace />;
  }
  if (loading && isNativeApp()) {
    return (
      <div className="min-h-screen bg-[#060b19] flex items-center justify-center text-slate-300 gap-2">
        <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
        <span className="text-sm">Loading TeleDrive Cloud...</span>
      </div>
    );
  }
  return <LandingPage />;
}

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-[#060b19] flex items-center justify-center text-slate-300 gap-2">
        <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
        <span className="text-sm">Loading TeleDrive Cloud...</span>
      </div>
    );
  }
  if (!user) return <Navigate to="/auth?mode=login" replace />;
  return children;
}

function EmailVerifyHandler({ children }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { setUser } = useAuth();
  const { showToast } = useToast();
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    const token = searchParams.get('verify_email');
    if (!token) return;

    setVerifying(true);
    apiFetch(`/auth/verify-email?token=${encodeURIComponent(token)}`)
      .then((res) => {
        setUser(res.user);
        searchParams.delete('verify_email');
        setSearchParams(searchParams, { replace: true });
        showToast('Email successfully verified! Welcome to TeleDrive.', 'success', 5000);
        navigate('/drive', { replace: true });
      })
      .catch((err) => {
        showToast(err.message || 'Verification failed', 'error', 5000);
        searchParams.delete('verify_email');
        setSearchParams(searchParams, { replace: true });
        navigate('/auth?mode=login', { replace: true });
      })
      .finally(() => setVerifying(false));
  }, [searchParams, setSearchParams, navigate, setUser, showToast]);

  if (verifying) {
    return (
      <div className="min-h-screen bg-[#060b19] flex flex-col items-center justify-center text-slate-200 gap-3">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
        <div className="text-sm font-semibold">Verifying your email &amp; activating storage...</div>
      </div>
    );
  }

  return children;
}

export default function App() {
  const [darkMode, setDarkMode] = useState(() => {
    return localStorage.getItem('td_theme') === 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      localStorage.setItem('td_theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('td_theme', 'light');
    }
  }, [darkMode]);

  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <UploadProvider>
            <EmailVerifyHandler>
              <Routes>
                <Route path="/" element={<HomeRoute />} />
                <Route path="/android-apk" element={<AndroidApkPage />} />
                <Route path="/compare" element={<ComparePage />} />
                <Route path="/privacy" element={<LegalPage type="privacy" />} />
                <Route path="/terms" element={<LegalPage type="terms" />} />
                <Route path="/auth" element={<AuthPage />} />
                <Route path="/s/:shareToken" element={<ShareViewPage />} />
                <Route path="/sf/:shareToken" element={<ShareViewPage isFolder />} />
                <Route
                  path="/drive"
                  element={
                    <ProtectedRoute>
                      <WorkspacePage darkMode={darkMode} setDarkMode={setDarkMode} />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/settings"
                  element={
                    <ProtectedRoute>
                      <SettingsPage />
                    </ProtectedRoute>
                  }
                />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </EmailVerifyHandler>
          </UploadProvider>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
