import Header from "./ui/Header.tsx";

/** Layout shell: the view fills the viewport on `bg`; the chrome floats over it. */
export default function App() {
  return (
    <div className="relative h-dvh w-full overflow-hidden bg-bg text-text">
      <main className="absolute inset-0" aria-label="Battleworld view" />
      <div className="absolute inset-x-0 top-0 z-10">
        <Header />
      </div>
    </div>
  );
}
