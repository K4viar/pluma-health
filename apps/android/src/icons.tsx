import { Image, type ImageSourcePropType } from "react-native";
import activity from "./assets/icons/activity.png";
import arrowLeft from "./assets/icons/arrow-left.png";
import bell from "./assets/icons/bell.png";
import bookOpen from "./assets/icons/book-open.png";
import briefcaseMedical from "./assets/icons/briefcase-medical.png";
import calculator from "./assets/icons/calculator.png";
import calendarClock from "./assets/icons/calendar-clock.png";
import calendarDays from "./assets/icons/calendar-days.png";
import calendarPlus from "./assets/icons/calendar-plus.png";
import check from "./assets/icons/check.png";
import chevronLeft from "./assets/icons/chevron-left.png";
import chevronRight from "./assets/icons/chevron-right.png";
import circleCheck from "./assets/icons/circle-check.png";
import clipboardList from "./assets/icons/clipboard-list.png";
import clock3 from "./assets/icons/clock-3.png";
import databaseBackup from "./assets/icons/database-backup.png";
import fileClock from "./assets/icons/file-clock.png";
import fileText from "./assets/icons/file-text.png";
import flaskConical from "./assets/icons/flask-conical.png";
import house from "./assets/icons/house.png";
import keyRound from "./assets/icons/key-round.png";
import link2 from "./assets/icons/link-2.png";
import listTodo from "./assets/icons/list-todo.png";
import lockKeyhole from "./assets/icons/lock-keyhole.png";
import logOut from "./assets/icons/log-out.png";
import menu from "./assets/icons/menu.png";
import messageSquare from "./assets/icons/message-square.png";
import mic from "./assets/icons/mic.png";
import monitor from "./assets/icons/monitor.png";
import moon from "./assets/icons/moon.png";
import pill from "./assets/icons/pill.png";
import plug from "./assets/icons/plug.png";
import pluma from "./assets/icons/pluma.png";
import plus from "./assets/icons/plus.png";
import printer from "./assets/icons/printer.png";
import rotateCcw from "./assets/icons/rotate-ccw.png";
import scrollText from "./assets/icons/scroll-text.png";
import search from "./assets/icons/search.png";
import send from "./assets/icons/send.png";
import settings from "./assets/icons/settings.png";
import shield from "./assets/icons/shield.png";
import slidersHorizontal from "./assets/icons/sliders-horizontal.png";
import sparkles from "./assets/icons/sparkles.png";
import square from "./assets/icons/square.png";
import star from "./assets/icons/star.png";
import sun from "./assets/icons/sun.png";
import trash2 from "./assets/icons/trash-2.png";
import triangleAlert from "./assets/icons/triangle-alert.png";
import userPlus from "./assets/icons/user-plus.png";
import users from "./assets/icons/users.png";
import wifiOff from "./assets/icons/wifi-off.png";
import x from "./assets/icons/x.png";

const iconSources = {
  activity,
  "arrow-left": arrowLeft,
  bell,
  "book-open": bookOpen,
  "briefcase-medical": briefcaseMedical,
  calculator,
  "calendar-clock": calendarClock,
  "calendar-days": calendarDays,
  "calendar-plus": calendarPlus,
  check,
  "chevron-left": chevronLeft,
  "chevron-right": chevronRight,
  "circle-check": circleCheck,
  "clipboard-list": clipboardList,
  "clock-3": clock3,
  "database-backup": databaseBackup,
  "file-clock": fileClock,
  "file-text": fileText,
  "flask-conical": flaskConical,
  house,
  "key-round": keyRound,
  "link-2": link2,
  "list-todo": listTodo,
  "lock-keyhole": lockKeyhole,
  "log-out": logOut,
  menu,
  "message-square": messageSquare,
  mic,
  monitor,
  moon,
  pill,
  plug,
  pluma,
  plus,
  printer,
  "rotate-ccw": rotateCcw,
  "scroll-text": scrollText,
  search,
  send,
  settings,
  shield,
  "sliders-horizontal": slidersHorizontal,
  sparkles,
  square,
  star,
  sun,
  "trash-2": trash2,
  "triangle-alert": triangleAlert,
  "user-plus": userPlus,
  users,
  "wifi-off": wifiOff,
  x,
} satisfies Record<string, ImageSourcePropType>;

export type IconName = keyof typeof iconSources;

export function Icon({ name, size = 18, color }: { name: IconName; size?: number; color: string }) {
  return (
    <Image
      source={iconSources[name]}
      resizeMode="contain"
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ width: size, height: size, tintColor: color }}
    />
  );
}
