import "@fontsource-variable/inter";
import "@fontsource-variable/outfit";
import { createRoot } from "react-dom/client";
import { Link, Logo, Router, Toaster, useUrl } from "./lib";
import { Admin } from "./screens/Admin";
import { Owner } from "./screens/Owner";
import { Home, Login, Report } from "./screens/Site";
import "./styles.css";

function App() {
  const { pathname } = useUrl();
  if (pathname === "/") return <Home />;
  if (pathname === "/report") return <Report />;
  if (pathname === "/login") return <Login />;
  if (pathname === "/admin") return <Admin />;
  if (pathname === "/app" || pathname.startsWith("/app/")) return <Owner />;
  return <div className="narrow stack"><Logo /><h1>There's nothing here</h1><Link to="/">Go to the start</Link></div>;
}

createRoot(document.getElementById("root")!).render(<Router><Toaster><App /></Toaster></Router>);
