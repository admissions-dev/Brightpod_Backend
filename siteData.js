'use strict';
/**
 * BrightPod site catalogue used for API validation (programmes / schedules).
 * Owned by the backend so production (Vercel) does not read the frontend repo filesystem.
 * Keep programmes and schedule names in sync with frontend/js/site-data.js.
 */
module.exports = {
  name: 'BrightPod Preschool & Academy',
  tagline: 'Where little dreams begin!',
  location: 'Perinthalmanna, Kerala',
  phone: '8590200407',
  phoneDisplay: '85902 00407',
  whatsapp: '918590200407',
  email: 'admissions@brightpod.in',
  feeDueDay: 5,
  programmes: ['Playschool', 'Nursery', 'Daycare', 'Evening Tuition'],
  schedules: [
    { id: 'half', name: 'Half-Day Care', short: 'Half-Day', time: '9:00 AM – 1:00 PM', desc: 'Mornings of play, songs and early learning.', for: ['Playschool', 'Nursery', 'Daycare'] },
    { id: 'extended', name: 'Extended Care', short: 'Extended', time: '9:00 AM – 3:30 PM', desc: 'Adds afternoon activities and rest time.', for: ['Playschool', 'Nursery', 'Daycare'] },
    { id: 'full', name: 'Full-Day Care', short: 'Full-Day', time: '9:00 AM – 5:00 PM', desc: 'A complete, caring day for working parents.', for: ['Playschool', 'Nursery', 'Daycare'] },
    { id: 'evening', name: 'Evening (6–8 PM daily)', short: 'Evening', time: '6:00 PM – 8:00 PM, daily', desc: 'Mathematics, English and Science for Std 8 to 10.', for: ['Evening Tuition'] }
  ]
};
