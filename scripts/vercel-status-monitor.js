/**
 * Vercel Status Monitor
 * 
 * Monitors Vercel's status page RSS feed and sends Telegram notifications
 * when incidents are detected
 * 
 * RSS Feed: https://www.vercel-status.com/history.rss
 * Run: node scripts/vercel-status-monitor.js
 */

import { load } from 'cheerio/slim';
import { parseStringPromise } from 'xml2js';
import { supabase } from './lib/supabaseAdmin.js';
import { sendTelegramMessage } from './lib/telegram.js';
import { fetchWithRetry } from './lib/fetchWithRetry.js';
import telegramHtml from './ci/telegram-html-escape.cjs';

const { escapeTelegramHtml } = telegramHtml;

const CONFIG = {
  VERCEL_STATUS_RSS: 'https://www.vercel-status.com/history.rss',
  // The workflow runs every 5 hours; the extra hour covers a late start.
  CHECK_HOURS: 6,
};

/**
 * Fetch and parse Vercel status RSS feed
 */
async function fetchVercelStatus() {
  try {
    console.log('📡 Fetching Vercel status RSS feed...');
    
    const response = await fetchWithRetry(CONFIG.VERCEL_STATUS_RSS, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*'
      }
    });

    if (!response.ok) {
      throw new Error(`RSS fetch error: ${response.status} ${response.statusText}`);
    }

    const xmlText = await response.text();
    const result = await parseStringPromise(xmlText);
    
    return result.rss.channel[0].item || [];
  } catch (error) {
    console.error('❌ Failed to fetch Vercel status:', error.message);
    throw error;
  }
}

/** Collapse whitespace, including the non-breaking kind. */
const cleanText = (text) => text.replace(/\s+/g, ' ').trim();

/**
 * Parse incident from RSS item
 */
function parseIncident(item) {
  try {
    const title = item.title?.[0] || 'Unknown incident';
    const link = item.link?.[0] || '';
    const pubDate = item.pubDate?.[0] || '';
    const description = item.description?.[0] || '';
    
    // Extract incident ID from link
    const incidentId = link.split('/').pop() || '';
    
    // Each update is one <p>: <small>date</small><br><strong>status</strong> - text.
    // The date holds nested <var> tags, so read it as HTML instead of with a regex.
    const $ = load(description);
    const updates = $('p')
      .toArray()
      .map((element) => {
        const paragraph = $(element);
        const date = cleanText(paragraph.find('small').first().text());
        const status = cleanText(paragraph.find('strong').first().text());
        paragraph.find('small').first().remove();
        paragraph.find('strong').first().remove();
        return { date, status, message: cleanText(paragraph.text()).replace(/^- /, '') };
      })
      .filter((update) => update.status);
    
    return {
      id: incidentId,
      title,
      link,
      pubDate: new Date(pubDate),
      updates,
      latestStatus: updates[0]?.status || 'Unknown',
      latestUpdate: updates[0]?.message || ''
    };
  } catch (error) {
    console.error('❌ Failed to parse incident:', error.message);
    return null;
  }
}

/**
 * Check if incident was already notified
 */
async function isIncidentNotified(incidentId) {
  try {
    const { data, error } = await supabase
      .from('vercel_status_notifications')
      .select('id')
      .eq('incident_id', incidentId)
      .single();
    
    if (error && error.code !== 'PGRST116') {
      throw error;
    }
    
    return !!data;
  } catch (error) {
    console.error('⚠️ Failed to check notification status:', error.message);
    return false; // Assume not notified if check fails
  }
}

/**
 * Mark incident as notified
 */
async function markIncidentNotified(incidentId, incidentTitle) {
  try {
    const { error } = await supabase
      .from('vercel_status_notifications')
      .insert({
        incident_id: incidentId,
        incident_title: incidentTitle,
        notified_at: new Date().toISOString()
      });
    
    if (error) throw error;
    
    console.log(`✅ Marked incident ${incidentId} as notified`);
  } catch (error) {
    console.error('⚠️ Failed to mark incident as notified:', error.message);
  }
}

/**
 * Format incident for Telegram message
 */
function formatIncidentMessage(incident) {
  const statusEmoji = {
    'Investigating': '🔍',
    'Identified': '✅',
    'Monitoring': '👀',
    'Resolved': '✅',
    'Update': '📝'
  };
  
  const emoji = statusEmoji[incident.latestStatus] || '⚠️';
  
  let message = `${emoji} <b>VERCEL STATUS ALERT</b>\n\n`;
  message += `📋 <b>${escapeTelegramHtml(incident.title)}</b>\n\n`;
  message += `🔴 Status: <b>${escapeTelegramHtml(incident.latestStatus)}</b>\n`;
  message += `📅 ${incident.pubDate.toLocaleString('tr-TR')}\n\n`;
  
  // Add latest update
  if (incident.latestUpdate) {
    message += `💬 <i>${escapeTelegramHtml(incident.latestUpdate)}</i>\n\n`;
  }
  
  // Add recent updates (max 3)
  if (incident.updates.length > 1) {
    message += `<b>📜 Son Güncellemeler:</b>\n`;
    incident.updates.slice(0, 3).forEach(update => {
      message += `• ${escapeTelegramHtml(update.date)} - <b>${escapeTelegramHtml(update.status)}</b>\n`;
    });
    message += '\n';
  }
  
  message += `🔗 <a href="${incident.link}">Detaylı Bilgi</a>\n`;
  message += `📊 <a href="https://www.vercel-status.com">Vercel Status Page</a>`;
  
  return message;
}

/**
 * Check for recent incidents and notify
 */
async function checkAndNotify() {
  try {
    console.log('🔍 Checking Vercel status...');
    
    const incidents = await fetchVercelStatus();
    console.log(`📊 Found ${incidents.length} total incidents in RSS feed`);
    
    // Filter recent incidents (last N hours)
    const cutoffTime = new Date(Date.now() - CONFIG.CHECK_HOURS * 60 * 60 * 1000);
    const recentIncidents = incidents
      .map(parseIncident)
      .filter(incident => incident && incident.pubDate > cutoffTime);
    
    console.log(`🔥 ${recentIncidents.length} incidents in last ${CONFIG.CHECK_HOURS} hour(s)`);
    
    if (recentIncidents.length === 0) {
      console.log('✅ No recent incidents found');
      return {
        checked: true,
        incidents: 0,
        notified: 0
      };
    }
    
    let notifiedCount = 0;
    
    for (const incident of recentIncidents) {
      // Skip if already notified
      const alreadyNotified = await isIncidentNotified(incident.id);
      if (alreadyNotified) {
        console.log(`⏭️ Skipping already notified incident: ${incident.id}`);
        continue;
      }
      
      // Only notify for non-resolved incidents or very recent resolved ones
      const shouldNotify = incident.latestStatus !== 'Resolved' || 
                          (Date.now() - incident.pubDate.getTime()) < 30 * 60 * 1000; // 30 min
      
      if (shouldNotify) {
        console.log(`📢 Notifying about incident: ${incident.title}`);
        
        const message = formatIncidentMessage(incident);
        await sendTelegramMessage(message);
        
        await markIncidentNotified(incident.id, incident.title);
        notifiedCount++;
        
        // Rate limit: wait 2 seconds between notifications
        if (notifiedCount < recentIncidents.length) {
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
    }
    
    console.log(`✅ Notified about ${notifiedCount} new incidents`);
    
    return {
      checked: true,
      incidents: recentIncidents.length,
      notified: notifiedCount
    };
    
  } catch (error) {
    console.error('❌ Check and notify error:', error.message);
    
    // Send error notification
    await sendTelegramMessage(
      `⚠️ <b>Vercel Status Monitor Hatası</b>\n\n` +
      `<code>${error.message}</code>\n\n` +
      `Lütfen sistem durumunu manuel kontrol edin:\n` +
      `https://www.vercel-status.com`
    );
    
    throw error;
  }
}

/**
 * Main execution
 */
async function main() {
  console.log('🚀 Vercel Status Monitor started');
  console.log(`⏰ Checking incidents from last ${CONFIG.CHECK_HOURS} hour(s)`);
  
  try {
    const result = await checkAndNotify();
    
    console.log('\n📊 Summary:');
    console.log(`   ✅ Check completed: ${result.checked}`);
    console.log(`   🔥 Recent incidents: ${result.incidents}`);
    console.log(`   📢 Notifications sent: ${result.notified}`);
    console.log('\n✨ Vercel Status Monitor completed successfully');
    
    process.exit(0);
  } catch (error) {
    console.error('\n❌ Vercel Status Monitor failed:', error.message);
    process.exit(1);
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export default {
  checkAndNotify,
  fetchVercelStatus,
  parseIncident,
  formatIncidentMessage
};

