import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { api, setCsrf } from "./api";
import { Loading } from "./ui";
export interface User {
  id: string;
  email: string;
  role: "owner" | "customer";
  customerId: string;
  name: string;
}
const AuthContext = createContext<{
  user: User | null;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}>({ user: null, signOut: async () => {}, refresh: async () => {} });
export const useAuth = () => useContext(AuthContext);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null),
    [loading, setLoading] = useState(true);
  const refresh = async () => {
    try {
      const result = await api("/api/auth/me");
      setCsrf(result.csrfToken);
      setUser(result.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void refresh();
    const listener = () => {
      setUser(null);
      setCsrf("");
    };
    window.addEventListener("gateway:unauthorized", listener);
    return () => window.removeEventListener("gateway:unauthorized", listener);
  }, []);
  const signOut = async () => {
    await api("/api/auth/logout", { method: "POST" });
    setUser(null);
    setCsrf("");
  };
  return (
    <AuthContext.Provider value={{ user, refresh, signOut }}>
      {loading ? <Loading /> : children}
    </AuthContext.Provider>
  );
}
