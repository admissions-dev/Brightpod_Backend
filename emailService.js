'use strict';
/**
 * BrightPod – email notifications for enquiries and admission applications.
 * Uses Nodemailer with SMTP settings from environment variables.
 * Never throws to callers for delivery failures; logs and returns { ok: false }.
 */
const nodemailer = require('nodemailer');

const env = process.env;
const SMTP_HOST = env.SMTP_HOST || '';
const SMTP_PORT = Number(env.SMTP_PORT) || 587;
const SMTP_SECURE = String(env.SMTP_SECURE || '').toLowerCase() === 'true' || SMTP_PORT === 465;
const SMTP_USER = env.SMTP_USER || '';
const SMTP_PASS = env.SMTP_PASS || '';
const MAIL_FROM = env.MAIL_FROM || SMTP_USER || 'noreply@brightpod.in';
const MAIL_TO = env.MAIL_TO || 'admissions@brightpod.in';

let transporter = null;

function isConfigured() {
  return Boolean(SMTP_HOST && SMTP_USER && SMTP_PASS && MAIL_TO);
}

function getTransporter() {
  if (!isConfigured()) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: { user: SMTP_USER, pass: SMTP_PASS }
    });
  }
  return transporter;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(iso) {
  const d = new Date(iso || Date.now());
  if (isNaN(d)) return String(iso || '');
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(d) + ' IST';
  } catch (e) {
    return d.toISOString();
  }
}

function enquiryTypeLabel(type) {
  return ({ enquiry: 'General enquiry', visit: 'Campus visit request', demo: 'Demo class request' })[type] || 'Enquiry';
}

function rowsHtml(pairs) {
  const filled = pairs.filter(([, v]) => v != null && String(v).trim() !== '');
  if (!filled.length) return '<tr><td colspan="2" style="padding:10px 12px;color:#666;">No details provided.</td></tr>';
  return filled.map(([label, value], i) => {
    const bg = i % 2 ? '#f7f9fc' : '#ffffff';
    return (
      '<tr style="background:' + bg + ';">' +
        '<td style="padding:10px 12px;border-bottom:1px solid #e6ebf2;font-weight:600;color:#1a2b4a;width:38%;vertical-align:top;">' +
          escapeHtml(label) +
        '</td>' +
        '<td style="padding:10px 12px;border-bottom:1px solid #e6ebf2;color:#243247;vertical-align:top;white-space:pre-wrap;">' +
          escapeHtml(value) +
        '</td>' +
      '</tr>'
    );
  }).join('');
}

function wrapEmail({ title, subtitle, tableRows, footerNote }) {
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + escapeHtml(title) + '</title></head>' +
    '<body style="margin:0;padding:0;background:#eef2f7;font-family:Nunito,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">' +
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eef2f7;padding:24px 12px;">' +
        '<tr><td align="center">' +
          '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 8px 24px rgba(21,101,224,.08);">' +
            '<tr><td style="background:linear-gradient(135deg,#1565e0,#2e9e2e);padding:22px 24px;color:#fff;">' +
              '<div style="font-size:13px;letter-spacing:.04em;opacity:.9;text-transform:uppercase;">BrightPod Preschool &amp; Academy</div>' +
              '<div style="font-size:22px;font-weight:800;margin-top:6px;line-height:1.3;">' + escapeHtml(title) + '</div>' +
              (subtitle ? '<div style="margin-top:8px;font-size:14px;opacity:.95;">' + escapeHtml(subtitle) + '</div>' : '') +
            '</td></tr>' +
            '<tr><td style="padding:8px 12px 4px;">' +
              '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;font-size:14px;line-height:1.45;">' +
                tableRows +
              '</table>' +
            '</td></tr>' +
            '<tr><td style="padding:16px 24px 24px;color:#667085;font-size:12px;line-height:1.5;">' +
              escapeHtml(footerNote || 'This message was sent automatically from the BrightPod website. Please follow up with the family soon.') +
            '</td></tr>' +
          '</table>' +
        '</td></tr>' +
      '</table>' +
    '</body></html>'
  );
}

function buildEnquiryEmail(row) {
  const kind = enquiryTypeLabel(row.type);
  const subject = 'New ' + kind + ' – ' + (row.name || 'Parent');
  const pairs = [
    ['Enquiry type', kind],
    ['Name', row.name],
    ['Mobile number', row.mobile],
    ['Programme', row.programme],
    ['Preferred date', row.date],
    ['Preferred time of day', row.time],
    ['Submitted', formatDateTime(row.createdAt)]
  ];
  const html = wrapEmail({
    title: 'New ' + kind,
    subtitle: 'A parent submitted details on the website.',
    tableRows: rowsHtml(pairs)
  });
  const text = pairs
    .filter(([, v]) => v != null && String(v).trim() !== '')
    .map(([k, v]) => k + ': ' + v)
    .join('\n');
  return { subject, html, text };
}

function buildAdmissionEmail(row) {
  const subject = 'New Admission Enquiry – ' + (row.childName || 'Child') + (row.regNo ? ' (' + row.regNo + ')' : '');
  const pairs = [
    ['Registration number', row.regNo],
    ['Child’s name', row.childName],
    ['Date of birth', row.dob],
    ['Gender', row.gender],
    ['Joining date', row.joiningDate],
    ['Programme', row.programme],
    ['Schedule', row.schedule],
    ['Father’s name', row.fatherName],
    ['Father’s occupation', row.fatherOccupation],
    ['Father’s mobile', row.fatherMobile],
    ['Mother’s name', row.motherName],
    ['Mother’s occupation', row.motherOccupation],
    ['Mother’s mobile', row.motherMobile],
    ['Email', row.email],
    ['Residential address', row.address],
    ['Emergency contact', row.emergencyName],
    ['Emergency mobile', row.emergencyMobile],
    ['Relationship', row.emergencyRelation],
    ['Allergies / medical', row.medical],
    ['Signed by', row.signedBy],
    ['Place', row.place],
    ['Submitted', formatDateTime(row.createdAt)]
  ];
  const html = wrapEmail({
    title: 'New admission application',
    subtitle: row.regNo ? 'Registration ' + row.regNo : 'A full registration was submitted online.',
    tableRows: rowsHtml(pairs)
  });
  const text = pairs
    .filter(([, v]) => v != null && String(v).trim() !== '')
    .map(([k, v]) => k + ': ' + v)
    .join('\n');
  return { subject, html, text };
}

async function sendMail(payload) {
  const tx = getTransporter();
  if (!tx) {
    console.warn('Email skipped: SMTP is not fully configured (SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_TO).');
    return { ok: false, skipped: true, error: 'SMTP not configured' };
  }
  try {
    const info = await tx.sendMail({
      from: MAIL_FROM,
      to: MAIL_TO,
      subject: payload.subject,
      text: payload.text,
      html: payload.html
    });
    return { ok: true, messageId: info.messageId };
  } catch (e) {
    console.error('Email delivery failed:', e.message);
    return { ok: false, error: e.message };
  }
}

async function sendEnquiryNotification(row) {
  return sendMail(buildEnquiryEmail(row));
}

async function sendAdmissionNotification(row) {
  return sendMail(buildAdmissionEmail(row));
}

module.exports = {
  isConfigured,
  sendEnquiryNotification,
  sendAdmissionNotification,
  buildEnquiryEmail,
  buildAdmissionEmail
};
