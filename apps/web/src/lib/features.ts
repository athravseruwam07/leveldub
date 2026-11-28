/**
 * Feature toggles for the web app. Flip a flag to bring a hidden feature
 * back; its code stays in place either way.
 */

/**
 * Quizzes: the "Quiz me" buttons (end screen, Tutor tab) and the /quiz pages.
 * The server's quiz API is left running; nothing calls it while this is off.
 */
export const QUIZ_ENABLED = false;
