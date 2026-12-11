import { BrowserRouter, Routes, Route, Link } from "react-router-dom";
import Index from "./pages/Index";
import Book from "./pages/Book";
import Admin from "./pages/Admin";

export default function App() {
  return (
    <BrowserRouter>
      <header className="site-header">
        <Link to="/">Studio Mira</Link>
        <nav>
          <Link to="/book">Book a visit</Link>
        </nav>
      </header>
      <Routes>
        <Route path="/" element={<Index />} />
        <Route path="/book" element={<Book />} />
        <Route path="/admin" element={<Admin />} />
      </Routes>
    </BrowserRouter>
  );
}
