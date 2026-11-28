import { Route, Routes } from "react-router";
import { HomePage } from "./pages/HomePage";
import { JobPage } from "./pages/JobPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { QuizPage } from "./pages/QuizPage";
import { WatchPage } from "./pages/WatchPage";
import { QUIZ_ENABLED } from "./lib/features";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/jobs/:jobId" element={<JobPage />} />
      <Route path="/watch/:trackId" element={<WatchPage />} />
      {QUIZ_ENABLED && <Route path="/quiz/:quizId" element={<QuizPage />} />}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
