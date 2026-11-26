import { Providers } from "./providers";
import { HackpackApp } from "./components/hackpack-app";

export default function Home() {
  return (
    <main>
      <header>
        <h1>
          Hack<span>pack</span>
        </h1>
        <p className="tagline">Describe your hackathon project. Get a README, a 90-second demo script and a submission blurb.</p>
      </header>
      <Providers>
        <HackpackApp />
      </Providers>
      <footer>
        Free, no login. This page runs a live A/B test with{" "}
        <a href="https://www.flagsmith.com/" target="_blank" rel="noreferrer">
          Flagsmith
        </a>{" "}
        to learn which input style helps most. We store an anonymous ID cookie and usage events only — never your text.
      </footer>
    </main>
  );
}
