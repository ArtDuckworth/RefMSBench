import crypto from "k6/crypto";

import { GRID, cell, jitterWithinCell } from "./geography.js";

import {
  AVERAGE_SPEED_KMH,
  CANCEL_SECONDS,
  PICKUP_SECONDS,
  RATING_SECONDS,
  TRIP_SECONDS,
  triangular,
} from "./live-sizing.mjs";

export const UINT32 = 4294967296;

export const SEED = __ENV.LIVE_SEED || "city";

export const TIME_SCALE = Number(__ENV.LIVE_TIME_SCALE || 0.25);

export function unit(salt, key) {
  const digest = crypto.sha256(`${SEED}:${salt}:${key}`, "hex");
  return parseInt(digest.substring(0, 8), 16) / UINT32;
}

export function scaled(seconds) {
  return Math.max(1, Math.round(seconds * TIME_SCALE));
}

export function pickupSeconds(key) {
  return scaled(triangular(unit("pickup", key), ...PICKUP_SECONDS));
}

export function tripSeconds(key) {
  return scaled(triangular(unit("trip", key), ...TRIP_SECONDS));
}

export function ratingSeconds(key) {
  return scaled(triangular(unit("rating", key), ...RATING_SECONDS));
}

export function cancelSeconds(key) {
  return scaled(triangular(unit("cancelwait", key), ...CANCEL_SECONDS));
}

export function distanceMeters(tripSecondsScaled) {
  const realSeconds = tripSecondsScaled / TIME_SCALE;
  return Math.max(
    1,
    Math.round((realSeconds / 3600) * AVERAGE_SPEED_KMH * 1000),
  );
}

export const AREA_ROW0 = 11;

export const AREA_COL0 = 8;

export const AREA_SPAN = 4;

export const AREA_CELLS = AREA_SPAN * AREA_SPAN;

export function areaCell(index) {
  const i = ((index % AREA_CELLS) + AREA_CELLS) % AREA_CELLS;
  const row = AREA_ROW0 + Math.floor(i / AREA_SPAN);
  const col = AREA_COL0 + (i % AREA_SPAN);
  return cell(row * GRID + col);
}

export function driverPosition(index, sequence) {
  const key = `${index}:${sequence}`;
  return jitterWithinCell(
    areaCell(sequence),
    unit("jitlat", key),
    unit("jitlng", key),
  );
}

export function tripEnds(key) {
  const p = Math.floor(unit("pickupcell", key) * AREA_CELLS);
  const d = Math.floor(unit("destcell", key) * GRID * GRID);
  return { pickup: areaCell(p), destination: cell(d) };
}

// Cabinet of Ministers Resolution No. 55 (2010): Ukrainian transliteration.
// https://zakon.rada.gov.ua/laws/show/55-2010-%D0%BF
export const FIRST = [
  "Andrii", // Андрій
  "Artem", // Артем
  "Bohdan", // Богдан
  "Danylo", // Данило
  "Denys", // Денис
  "Dmytro", // Дмитро
  "Hlib", // Гліб
  "Ivan", // Іван
  "Maksym", // Максим
  "Mykhailo", // Михайло
  "Mykola", // Микола
  "Nazar", // Назар
  "Oleh", // Олег
  "Oleksandr", // Олександр
  "Oleksii", // Олексій
  "Petro", // Петро
  "Roman", // Роман
  "Taras", // Тарас
  "Viktor", // Віктор
  "Yaroslav", // Ярослав
  "Anastasiia", // Анастасія
  "Bohdana", // Богдана
  "Daryna", // Дарина
  "Halyna", // Галина
  "Hanna", // Ганна
  "Iryna", // Ірина
  "Kateryna", // Катерина
  "Khrystyna", // Христина
  "Lesia", // Леся
  "Liliia", // Лілія
  "Mariia", // Марія
  "Nadiia", // Надія
  "Nataliia", // Наталія
  "Oksana", // Оксана
  "Olena", // Олена
  "Olha", // Ольга
  "Solomiia", // Соломія
  "Sofiia", // Софія
  "Uliana", // Уляна
  "Yuliia", // Юлія
];

export const LAST = [
  "Bilous", // Білоус
  "Bilyk", // Білик
  "Bondar", // Бондар
  "Bondarenko", // Бондаренко
  "Borysenko", // Борисенко
  "Chernenko", // Черненко
  "Danylchuk", // Данильчук
  "Doroshenko", // Дорошенко
  "Dubas", // Дубас
  "Fedorchenko", // Федорченко
  "Havryliuk", // Гаврилюк
  "Hnatiuk", // Гнатюк
  "Hrytsenko", // Гриценко
  "Ivashchenko", // Іващенко
  "Klymenko", // Клименко
  "Koval", // Коваль
  "Kovalenko", // Коваленко
  "Kovalchuk", // Ковальчук
  "Kravchenko", // Кравченко
  "Kravchuk", // Кравчук
  "Kushnir", // Кушнір
  "Lysenko", // Лисенко
  "Marchuk", // Марчук
  "Melnyk", // Мельник
  "Moroz", // Мороз
  "Oliinyk", // Олійник
  "Pavlenko", // Павленко
  "Petrenko", // Петренко
  "Polishchuk", // Поліщук
  "Prokopchuk", // Прокопчук
  "Rudenko", // Руденко
  "Savchenko", // Савченко
  "Savchuk", // Савчук
  "Shevchenko", // Шевченко
  "Shevchuk", // Шевчук
  "Tkachenko", // Ткаченко
  "Voloshyn", // Волошин
  "Zhuravel", // Журавель
  "Zinchenko", // Зінченко
  "Yaroshenko", // Ярошенко
];

export function personName(index) {
  const i = Math.abs(index);
  const first = FIRST[i % FIRST.length];
  const last = LAST[Math.floor(i / FIRST.length) % LAST.length];
  const combos = FIRST.length * LAST.length;
  if (i < combos) {
    return `${first} ${last}`;
  }
  // Disambiguate names after exhausting the first-name/surname combinations.
  return `${first} ${String.fromCharCode(65 + ((Math.floor(i / combos) - 1) % 26))}. ${last}`;
}
