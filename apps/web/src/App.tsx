import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { Login, PublicCatalog } from "./public-auth";
import { Account } from "./pages/account";
import { Shell } from "./shell";
import {
  Overview,
  Keys,
  Models,
  Usage,
  Generations,
  Connection,
} from "./pages/customer";
import {
  Customers,
  Pricing,
  ModelRoutes,
  AdminRequests,
  ServiceStatus,
} from "./pages/admin";
function Owner({ children }: { children: React.ReactNode }) {
  return useAuth().user?.role === "owner" ? (
    children
  ) : (
    <Navigate to="/" replace />
  );
}
function Authenticated() {
  const { user } = useAuth();
  if (!user) return <Login />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Overview />} />
        <Route path="keys" element={<Keys />} />
        <Route path="models" element={<Models />} />
        <Route path="usage" element={<Usage />} />
        <Route path="generations" element={<Generations />} />
        <Route path="connect" element={<Connection />} />
        <Route path="account" element={<Account />} />
        <Route
          path="admin/customers"
          element={
            <Owner>
              <Customers />
            </Owner>
          }
        />
        <Route
          path="admin/pricing"
          element={
            <Owner>
              <Pricing />
            </Owner>
          }
        />
        <Route
          path="admin/routes"
          element={
            <Owner>
              <ModelRoutes />
            </Owner>
          }
        />
        <Route
          path="admin/requests"
          element={
            <Owner>
              <AdminRequests />
            </Owner>
          }
        />
        <Route
          path="admin/status"
          element={
            <Owner>
              <ServiceStatus />
            </Owner>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/catalog" element={<PublicCatalog />} />
          {[
            "/login",
            "/register",
            "/verify-email",
            "/forgot-password",
            "/reset-password",
            "/resend-verification",
            "/activate",
          ].map((path) => (
            <Route key={path} path={path} element={<Login key={path} />} />
          ))}
          <Route path="/*" element={<Authenticated />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
