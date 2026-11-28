/**
 * Where the loading flight goes for each dub language: the country, a point
 * to land on, a rough outline that lights up on arrival, and the crew's
 * announcement and welcome.
 */
import type { LanguageCode } from "@leveldub/shared";

export interface Destination {
  /** "Spain" */
  country: string;
  /** "SPAIN" (boarding pass, labels) */
  upper: string;
  /** "ES" */
  code: string;
  /** Landing point. */
  lat: number;
  lon: number;
  /** Country outline as [lon, lat] points, lit up on arrival. */
  outline: [number, number][];
  /** Boarding announcement, in the language and in English. */
  announce: { text: string; en: string; voice: string };
  /** Shown on arrival. */
  welcome: string;
  welcomeEn: string;
}

/** Toronto: the flight always leaves from "home". */
export const HOME = { lat: 43.65, lon: -79.38 };

const SPAIN: Destination = {
  country: "Spain",
  upper: "SPAIN",
  code: "ES",
  lat: 40.3,
  lon: -3.7,
  outline: [
    [-9.3, 43.0], [-8.0, 43.7], [-5.8, 43.6], [-3.6, 43.5], [-1.8, 43.4], [-1.5, 43.3], [0.7, 42.8], [3.2, 42.4], [3.3, 41.9], [2.1, 41.3],
    [0.9, 41.0], [0.0, 40.0], [-0.3, 39.4], [0.2, 38.7], [-0.7, 37.6], [-1.6, 37.0], [-2.1, 36.7], [-4.4, 36.7], [-5.4, 36.0], [-6.3, 36.8],
    [-7.4, 37.2], [-7.0, 38.0], [-7.3, 38.9], [-7.0, 39.7], [-7.5, 40.3], [-6.8, 41.0], [-6.6, 41.9], [-8.2, 42.0], [-8.9, 41.9],
  ],
  announce: {
    text: "Pasajeros con destino a España, embarquen por favor.",
    en: "Passengers travelling to Spain, please board.",
    voice: "es-ES",
  },
  welcome: "Bienvenidos a España",
  welcomeEn: "Welcome to Spain.",
};

export const DESTINATIONS: Partial<Record<LanguageCode, Destination>> = {
  es: SPAIN,
  fr: {
    country: "France",
    upper: "FRANCE",
    code: "FR",
    lat: 48.86,
    lon: 2.35,
    outline: [
      [-1.8, 43.4], [-1.2, 46.2], [-2.2, 47.1], [-4.7, 47.9], [-4.6, 48.6], [-1.6, 48.7], [-1.4, 49.7], [0.2, 49.7], [1.6, 50.9], [2.6, 51.1],
      [4.2, 49.9], [6.2, 49.5], [8.2, 49.0], [7.6, 47.6], [6.9, 47.4], [6.0, 46.4], [7.0, 45.9], [6.6, 45.1], [7.0, 44.2], [7.5, 43.8],
      [6.2, 43.1], [4.6, 43.4], [3.1, 43.1], [3.0, 42.5], [1.4, 42.6], [-0.6, 42.8],
    ],
    announce: {
      text: "Passagers à destination de la France, veuillez embarquer.",
      en: "Passengers travelling to France, please board.",
      voice: "fr-FR",
    },
    welcome: "Bienvenue en France",
    welcomeEn: "Welcome to France.",
  },
  de: {
    country: "Germany",
    upper: "GERMANY",
    code: "DE",
    lat: 52.52,
    lon: 13.4,
    outline: [
      [6.0, 51.9], [6.9, 53.6], [8.6, 53.9], [8.9, 54.9], [10.0, 54.7], [11.0, 54.0], [13.0, 54.4], [14.3, 53.9], [14.6, 52.6], [15.0, 51.1],
      [12.2, 50.3], [13.8, 48.8], [13.0, 47.5], [10.4, 47.3], [7.6, 47.6], [8.2, 49.0], [6.4, 49.5], [6.1, 50.8],
    ],
    announce: {
      text: "Passagiere mit Ziel Deutschland, bitte einsteigen.",
      en: "Passengers travelling to Germany, please board.",
      voice: "de-DE",
    },
    welcome: "Willkommen in Deutschland",
    welcomeEn: "Welcome to Germany.",
  },
  pt: {
    country: "Brazil",
    upper: "BRAZIL",
    code: "BR",
    lat: -23.5,
    lon: -46.6,
    outline: [
      [-60.0, 5.2], [-51.6, 4.2], [-50.0, 1.7], [-48.5, -1.4], [-44.2, -2.6], [-38.5, -3.7], [-35.0, -5.4], [-34.8, -7.6], [-37.0, -11.0],
      [-39.0, -13.5], [-39.2, -17.7], [-40.9, -21.9], [-44.6, -23.4], [-48.6, -26.6], [-49.6, -29.2], [-53.4, -33.7], [-55.6, -30.9],
      [-57.6, -30.2], [-53.8, -27.1], [-54.6, -25.6], [-55.0, -24.0], [-57.9, -22.1], [-58.1, -20.2], [-57.7, -17.6], [-60.2, -16.3],
      [-65.3, -10.9], [-70.1, -11.0], [-73.0, -9.0], [-73.9, -7.3], [-70.0, -4.2], [-69.6, -1.0], [-69.9, 1.7], [-66.9, 1.2], [-64.0, 2.5],
      [-60.7, 4.9],
    ],
    announce: {
      text: "Passageiros com destino ao Brasil, embarquem, por favor.",
      en: "Passengers travelling to Brazil, please board.",
      voice: "pt-BR",
    },
    welcome: "Bem-vindos ao Brasil",
    welcomeEn: "Welcome to Brazil.",
  },
};

export function destinationFor(language: LanguageCode): Destination {
  return DESTINATIONS[language] ?? SPAIN;
}
