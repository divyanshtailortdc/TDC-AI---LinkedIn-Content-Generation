import {
  instantOf,
  localDayKey,
  WEEKDAY_NAMES,
  zonedParts
} from '@/lib/schedule-time'

/**
 * Times in Robin's chat are the user's wall-clock times: the model writes
 * "2026-12-08T09:00" and the server reads it in the user's time zone, so the
 * model never does time-zone arithmetic.
 */

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

/** The instant a wall-clock "YYYY-MM-DDTHH:mm" names in `zone`; null when it is not one. */
export function localDateTime(value: string, zone: string): Date | null {
  const match = LOCAL_DATE_TIME.exec(value.trim())
  if (!match) return null
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number
  ]
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour > 23 || minute > 59) return null
  const instant = instantOf({ year, month, day }, hour * 60 + minute, zone)
  // 31 February rolls over into March: not a date.
  const shown = zonedParts(instant, zone)
  if (shown.month !== month || shown.day !== day) return null
  return instant
}

/** "Monday 2026-12-07": today in the user's time zone, for the instructions. */
export function todayIn(zone: string, now = new Date()): string {
  return `${WEEKDAY_NAMES[zonedParts(now, zone).weekday]} ${localDayKey(now, zone)}`
}
