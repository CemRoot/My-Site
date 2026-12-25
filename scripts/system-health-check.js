/**
 * System Health Check Script
 * 
 * Checks the health of all system components and sends a report to Telegram
 * Can be run manually or as a scheduled job
 */

import { appendFileSync } from 'node:fs';
import { supabase } from './lib/supabaseAdmin.js';
import { env } from './lib/config.js';
import { sendTelegramMessage } from './lib/telegram.js';
import { redactSecrets } from './lib/redact.js';
import { fetchWithRetry } from './lib/fetchWithRetry.js';
import { GROQ_ENHANCEMENT_MODEL } from '../lib/groqModels.js';

/** Components whose failure turns the run red, with the name used in the alarm. */
const CRITICAL_COMPONENTS = {
  supabase: 'Supabase',
  firecrawl: 'Firecrawl',
  groq: 'Groq AI',
  telegram: 'Telegram Bot',
};

const escapeHtml = (value) =>
  String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Upstream error text for the report: a whole HTML error page would exceed Telegram's limit. */
const reportError = (value) => escapeHtml(String(value ?? '').slice(0, 300));

/**
 * Check Supabase connection and get stats
 */
async function checkSupabase() {
  try {
    console.log('🔍 Checking Supabase...');
    
    // Test connection
    const { count: articleCount, error: countError } = await supabase
      .from('tech_news_articles')
      .select('*', { count: 'exact', head: true });
    
    if (countError) throw countError;
    
    // Get recent articles (last 24 hours)
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    
    const { data: recentArticles, error: recentError } = await supabase
      .from('tech_news_articles')
      .select('id, title, created_at')
      .gte('created_at', yesterday.toISOString())
      .order('created_at', { ascending: false });
    
    if (recentError) throw recentError;
    
    console.log('✅ Supabase: OK');
    return {
      status: 'healthy',
      totalArticles: articleCount,
      recentArticles: recentArticles.length,
      lastArticle: recentArticles[0]?.created_at || 'N/A'
    };
  } catch (error) {
    console.error('❌ Supabase: FAILED');
    return {
      status: 'unhealthy',
      error: redactSecrets(error.message)
    };
  }
}

/**
 * Check Firecrawl API
 */
async function checkFirecrawl() {
  try {
    console.log('🔍 Checking Firecrawl API...');
    
    // Test API with a simple request
    const response = await fetchWithRetry('https://api.firecrawl.dev/v1/scrape', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${env.FIRECRAWL_API_KEY}`
      },
      body: JSON.stringify({
        url: 'https://example.com',
        formats: ['markdown']
      })
    }, { timeoutMs: 45000 });
    
    if (response.status === 401 || response.status === 403) {
      throw new Error('API key invalid or unauthorized');
    }

    // Firecrawl answers 402, and sometimes 429, when the credits are used up.
    const body = response.ok ? '' : await response.text().catch(() => '');
    if (response.status === 402 || (response.status === 429 && /credit|quota/i.test(body))) {
      throw new Error(`Credits exhausted (HTTP ${response.status})`);
    }

    // A plain rate limit means the key works and the service is up.
    if (response.status === 429) {
      console.warn('⚠️ Firecrawl API: rate limited');
      return { status: 'degraded', error: 'Rate limited (HTTP 429)' };
    }

    if (!response.ok) {
      throw new Error(`Firecrawl API returned HTTP ${response.status}`);
    }
    
    console.log('✅ Firecrawl API: OK');
    return {
      status: 'healthy',
      statusCode: response.status
    };
  } catch (error) {
    console.error('❌ Firecrawl API: FAILED');
    return {
      status: 'unhealthy',
      error: redactSecrets(error.message)
    };
  }
}

/**
 * Check Groq API
 */
async function checkGroq() {
  try {
    console.log('🔍 Checking Groq API...');
    
    // Test API with a simple completion request
    const response = await fetchWithRetry('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${env.GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: GROQ_ENHANCEMENT_MODEL,
        messages: [{ role: 'user', content: 'test' }],
        max_tokens: 5
      })
    });
    
    if (response.status === 401 || response.status === 403) {
      throw new Error('API key invalid or unauthorized');
    }

    // The pipelines share this quota, so a busy moment is not an outage.
    if (response.status === 429) {
      console.warn('⚠️ Groq API: rate limited');
      return { status: 'degraded', error: 'Rate limited (HTTP 429)' };
    }

    // Any other non-2xx is unhealthy. Checking only 401/403 meant a 404 ("the model
    // does not exist") reported healthy — which is why this check stayed green
    // through the 2026-08-16 decommission that broke the scraper.
    if (!response.ok) {
      const detail = response.status === 404
        ? ` — model "${GROQ_ENHANCEMENT_MODEL}" may have been decommissioned`
        : '';
      throw new Error(`Groq API returned HTTP ${response.status}${detail}`);
    }

    console.log('✅ Groq API: OK');
    return {
      status: 'healthy',
      statusCode: response.status
    };
  } catch (error) {
    console.error('❌ Groq API: FAILED');
    return {
      status: 'unhealthy',
      error: redactSecrets(error.message)
    };
  }
}

/**
 * Check Telegram Bot
 */
async function checkTelegram() {
  try {
    console.log('🔍 Checking Telegram Bot...');
    
    const response = await fetchWithRetry(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`);
    
    if (!response.ok) {
      throw new Error(`Telegram API error: ${response.status}`);
    }
    
    const data = await response.json();
    
    console.log('✅ Telegram Bot: OK');
    return {
      status: 'healthy',
      botName: data.result.username
    };
  } catch (error) {
    console.error('❌ Telegram Bot: FAILED');
    return {
      status: 'unhealthy',
      error: redactSecrets(error.message)
    };
  }
}

/**
 * Check GitHub Actions workflow status
 */
async function checkGitHubActions() {
  try {
    console.log('🔍 Checking GitHub Actions status...');
    
    // This is a basic check - in production, you'd query GitHub API
    // For now, we'll just return a placeholder
    
    return {
      status: 'healthy',
      note: 'Görüntülemek için GitHub Actions sekmesine gidin'
    };
  } catch (error) {
    return {
      status: 'unknown',
      error: redactSecrets(error.message)
    };
  }
}

/**
 * Check Vercel Status
 */
async function checkVercelStatus() {
  try {
    console.log('🔍 Checking Vercel status...');
    
    // Current status only. The history feed also lists resolved incidents, which
    // kept this report on "problem detected" every day.
    const response = await fetchWithRetry('https://www.vercel-status.com/api/v2/status.json');
    if (!response.ok) {
      throw new Error(`Status fetch error: ${response.status}`);
    }
    
    const { status } = await response.json();
    
    console.log('✅ Vercel Status: OK');
    return {
      status: status.indicator === 'none' ? 'healthy' : 'degraded',
      description: status.description,
      statusPage: 'https://www.vercel-status.com'
    };
  } catch (error) {
    console.error('❌ Vercel Status: FAILED');
    return {
      status: 'unknown',
      error: redactSecrets(error.message)
    };
  }
}

/**
 * Generate health report
 */
function generateReport(checks) {
  const allHealthy = Object.values(checks).every(check => check.status === 'healthy');
  const healthEmoji = allHealthy ? '✅' : '⚠️';
  
  const currentTime = new Date().toLocaleString('tr-TR', { timeZone: 'Europe/Dublin' });
  
  let report = `${healthEmoji} <b>SİSTEM SAĞLIK RAPORU</b>\n`;
  report += `⏰ ${currentTime}\n\n`;
  
  // Supabase
  report += `<b>📊 Supabase Database</b>\n`;
  if (checks.supabase.status === 'healthy') {
    report += `✅ Durum: Bağlı\n`;
    report += `📰 Toplam haber: ${checks.supabase.totalArticles}\n`;
    report += `🆕 Son 24 saat: ${checks.supabase.recentArticles} yeni haber\n`;
    report += `⏰ Son haber: ${new Date(checks.supabase.lastArticle).toLocaleString('tr-TR')}\n`;
  } else {
    report += `❌ Durum: Bağlantı hatası\n`;
    report += `🔍 Hata: ${reportError(checks.supabase.error)}\n`;
  }
  report += `\n`;
  
  // Firecrawl API
  report += `<b>🌐 Firecrawl API</b>\n`;
  if (checks.firecrawl.status === 'healthy') {
    report += `✅ Durum: Aktif\n`;
  } else if (checks.firecrawl.status === 'degraded') {
    report += `⚠️ Durum: Aktif, istek sınırına takıldı\n`;
    report += `🔍 ${reportError(checks.firecrawl.error)}\n`;
  } else {
    report += `❌ Durum: Hata\n`;
    report += `🔍 Hata: ${reportError(checks.firecrawl.error)}\n`;
  }
  report += `\n`;
  
  // Groq API
  report += `<b>🤖 Groq AI API</b>\n`;
  if (checks.groq.status === 'healthy') {
    report += `✅ Durum: Aktif\n`;
  } else if (checks.groq.status === 'degraded') {
    report += `⚠️ Durum: Aktif, istek sınırına takıldı\n`;
    report += `🔍 ${reportError(checks.groq.error)}\n`;
  } else {
    report += `❌ Durum: Hata\n`;
    report += `🔍 Hata: ${reportError(checks.groq.error)}\n`;
  }
  report += `\n`;
  
  // Telegram Bot
  report += `<b>📱 Telegram Bot</b>\n`;
  if (checks.telegram.status === 'healthy') {
    report += `✅ Durum: Aktif\n`;
    report += `🤖 Bot: @${checks.telegram.botName}\n`;
  } else {
    report += `❌ Durum: Hata\n`;
    report += `🔍 Hata: ${reportError(checks.telegram.error)}\n`;
  }
  report += `\n`;
  
  // GitHub Actions
  report += `<b>🔄 GitHub Actions</b>\n`;
  report += `✅ Durum: Aktif\n`;
  report += `⏰ Çalışma: Pazartesi-Cuma 13:00, 15:00 UTC\n`;
  report += `\n`;
  
  // Vercel Status
  report += `<b>☁️ Vercel Platform</b>\n`;
  if (checks.vercel.status === 'healthy') {
    report += `✅ Durum: Tüm sistemler çalışıyor\n`;
  } else if (checks.vercel.status === 'degraded') {
    report += `⚠️ Durum: Sorun tespit edildi\n`;
    report += `📋 Olay: ${escapeHtml(checks.vercel.description)}\n`;
  } else {
    report += `❓ Durum: Bilinmiyor\n`;
    report += `🔍 Hata: ${reportError(checks.vercel.error)}\n`;
  }
  report += `🔗 <a href="${checks.vercel.statusPage || 'https://www.vercel-status.com'}">Status Page</a>\n`;
  report += `\n`;
  
  // Overall status
  if (allHealthy) {
    report += `<i>✨ Tüm sistemler normal çalışıyor</i>`;
  } else {
    report += `<i>⚠️ Bazı sistemlerde sorun tespit edildi. Yukarıdaki detayları inceleyin.</i>`;
  }
  
  return report;
}

/**
 * Main health check function
 */
async function runHealthCheck() {
  console.log('🏥 Starting system health check...\n');
  
  try {
    // Run all checks in parallel
    const [supabase, firecrawl, groq, telegram, github, vercel] = await Promise.all([
      checkSupabase(),
      checkFirecrawl(),
      checkGroq(),
      checkTelegram(),
      checkGitHubActions(),
      checkVercelStatus()
    ]);
    
    const checks = {
      supabase,
      firecrawl,
      groq,
      telegram,
      github,
      vercel
    };
    
    // Generate report
    const report = generateReport(checks);
    
    // Print first: the log must hold the report even when Telegram is down.
    console.log('\n📊 HEALTH CHECK REPORT:');
    console.log('='.repeat(60));
    console.log(report.replace(/<[^>]*>/g, '')); // Remove HTML tags for console
    console.log('='.repeat(60));
    
    console.log('\n📤 Sending report to Telegram...');
    try {
      await sendTelegramMessage(report);
      console.log('✅ Report sent successfully!\n');
    } catch (error) {
      console.error('❌ Report could not be sent:', redactSecrets(error.message));
      checks.telegram = { status: 'unhealthy' };
    }
    
    // Only fail if CRITICAL systems are unhealthy. Degraded (rate limited, or a
    // Vercel incident) is a warning in the report.
    const failed = Object.keys(CRITICAL_COMPONENTS)
      .filter((key) => checks[key].status === 'unhealthy')
      .map((key) => CRITICAL_COMPONENTS[key]);
    
    // The workflow's alarm message names these components.
    if (failed.length > 0 && process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `failed=${failed.join(', ')}\n`);
    }
    
    process.exit(failed.length > 0 ? 1 : 0);
    
  } catch (error) {
    console.error('💥 Fatal error during health check:', redactSecrets(error));
    
    // Try to send error notification
    try {
      await sendTelegramMessage(
        `🚨 <b>SİSTEM SAĞLIK KONTROLÜ HATASI</b>\n\n` +
        `❌ Sağlık kontrolü çalıştırılamadı\n` +
        `🔍 Hata: ${redactSecrets(error.message)}\n` +
        `⏰ ${new Date().toLocaleString('tr-TR')}`
      );
    } catch (telegramError) {
      console.error('Failed to send error notification:', redactSecrets(telegramError));
    }
    
    process.exit(1);
  }
}

// Run the health check
runHealthCheck();

