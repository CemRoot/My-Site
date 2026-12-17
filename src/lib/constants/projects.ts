/**
 * Project data displayed on the portfolio
 */

import { Eye, Database, Bot, Plane, Globe } from 'lucide-react';
import { Youtube } from '../../components/icons/brand-icons';
import { PROJECT_URLS } from './urls';

export const PROJECTS = [
  {
    title: 'DeepFake Detection Framework',
    description: 'MSc Dissertation: Novel deep learning framework using Attention-Enhanced EfficientNetB7 achieving 97% accuracy on 10,000+ synthetic images.',
    icon: Eye,
    tags: ['Python', 'TensorFlow', 'CNN', 'Streamlit', 'Machine Learning'],
    color: 'primary',
    stats: ['97% Accuracy', '10K+ Images', 'Real-time Prediction'],
    details: 'Developed a comprehensive deep learning framework for deepfake detection as part of my MSc dissertation. Conducted statistical analysis, feature engineering, and hyperparameter tuning on a dataset of over 10,000 synthetic images.',
    highlights: [
      'Achieved 97% classification accuracy through advanced CNN architecture',
      'Evaluated multiple ML models: CNN, SVM, Random Forest',
      'Performed comprehensive statistical analysis and cross-validation',
      'Built Streamlit web application for real-time prediction',
      'Applied feature engineering and model performance analysis',
    ],
    github: PROJECT_URLS.deepfakeGithub,
    link: PROJECT_URLS.deepfakeDemo,
  },
  {
    title: 'YouTube AI Summarizer',
    description:
      'Free Chrome extension: AI summaries, key points, detailed analysis, two-host AI podcast (Gemini TTS), and transcript-grounded chat for any YouTube video — Groq or Ollama Cloud, 20+ languages, open source.',
    icon: Youtube,
    tags: [
      'Chrome Extension',
      'JavaScript',
      'Manifest V3',
      'Groq',
      'Ollama Cloud',
      'Gemini TTS',
    ],
    color: 'secondary',
    stats: ['Chrome Web Store', 'BYOK / No subscription', '20+ languages'],
    details:
      'Shipped a privacy-first Chrome extension that extracts YouTube captions, runs a single efficient LLM call for summary + key points + deep analysis, and adds podcast generation plus chat grounded in the transcript. Users bring their own Groq or Ollama Cloud API key; keys stay in the browser. Fully open source with CI/CD and store listing.',
    highlights: [
      'Published on the Chrome Web Store with onboarding, settings, LRU cache, and SPA-safe YouTube integration',
      'Dual provider support (Groq and Ollama Cloud) with model selection and localized UI',
      'AI podcast mode via Gemini TTS with player controls and WAV export',
      'Video chat tab answers follow-up questions strictly from transcript context',
      'Automated maintenance: InnerTube client monitoring and transcript health checks in GitHub Actions',
    ],
    github: PROJECT_URLS.youtubeAiSummarizerGithub,
    link: PROJECT_URLS.youtubeAiSummarizerStore,
    linkLabel: 'Chrome Web Store',
  },
  {
    title: 'Irish Legal Assistant',
    description: 'Version 2.0 of Ireland Expat Assistant, rebuilt as a ChatGPT plugin backed by its own MCP server. Source-first research on the law of the Republic of Ireland, from employment and housing to tax, immigration and courts.',
    icon: Globe,
    tags: ['ChatGPT Plugin', 'MCP', 'RAG', 'LLM', 'Irish Law', 'Immigration', 'Irish Tax'],
    color: 'secondary',
    stats: ['v2.0 · ChatGPT Plugin', 'Own MCP Server', '11 Legal Areas'],
    details: 'Irish Legal Assistant is the second generation of Ireland Expat Assistant. The first version was a Custom GPT; when OpenAI moved those capabilities to its plugin platform, the project was re-engineered as a ChatGPT plugin with a dedicated MCP server (mcp.cemkoyluoglu.tech) and an Irish legal research skill. It answers from official Irish sources, guided by a built-in map of the responsible public bodies, official websites and starting statutes for each area: employment, housing and the RTB, consumer rights, Revenue and tax, immigration, traffic and Garda matters, family law, courts, data protection, health and debt. If the user uploads their own legal sources, those are checked first. It provides general legal information for education and research only; it is not legal advice.',
    highlights: [
      'Re-engineered from a Custom GPT (v1) into a ChatGPT plugin (v2.0) with a dedicated MCP server',
      'Source-first answers: current Revised Acts and official guidance, with relevant sections identified where possible',
      'Built-in map of responsible public bodies, official websites and starting statutes for each legal area',
      'Separates the law from practical procedure and flags uncertainty and urgent deadlines',
      'Checks user-uploaded legal sources first when provided',
      'Published privacy notice; no separate storage of prompts or documents by the developer',
    ],
    link: PROJECT_URLS.irishLegalAssistant,
    linkLabel: 'ChatGPT Plugin',
    legacyLink: PROJECT_URLS.irelandExpatAssistant,
    legacyLinkLabel: 'Previous version (v1, Custom GPT)',
  },
  {
    title: 'Automated Data Analysis System',
    description: 'Python-based system for automated data collection, cleaning, and analysis reducing manual processing time by 60%.',
    icon: Database,
    tags: ['Python', 'Pandas', 'NumPy', 'Matplotlib', 'Data Visualization'],
    color: 'secondary',
    stats: ['60% Time Saved', 'Automated Workflows', 'Visual Dashboards'],
    details: 'Built a comprehensive automated data analysis system implementing statistical analysis workflows and data visualization dashboards for efficient data processing.',
    highlights: [
      'Reduced manual data processing time by 60%',
      'Implemented automated data collection and cleaning pipelines',
      'Created interactive dashboards using Matplotlib',
      'Applied statistical analysis and data visualization techniques',
      'Automated report generation and insights delivery',
    ],
  },
  {
    title: 'Customer Dashboard Platform',
    description: 'Enterprise Django application with Oracle DB serving 100+ customers with comprehensive dashboards and control panels.',
    icon: Bot,
    tags: ['Django', 'Oracle DB', 'PostgreSQL', 'REST API', 'Web Scraping'],
    color: 'accent',
    stats: ['100+ Customers', '40% Efficiency Gain', 'Enterprise Scale'],
    details: 'Developed comprehensive dashboards and control panels for over 100 customers at Art-In Systems, enhancing data presentation and accessibility with enterprise-grade solutions.',
    highlights: [
      'Built scalable dashboards for 100+ customers using Django',
      'Enhanced data processing efficiency by 40% with Selenium & Beautiful Soup',
      'Optimized MySQL queries for improved data retrieval',
      'Implemented automated data extraction and ETL pipelines',
      'Conducted exploratory data analysis for business insights',
      'Worked with Oracle DB and PostgreSQL for secure data storage',
    ],
  },
  {
    title: 'FlyBee Drone Courier',
    description: 'Aviation start-up project leveraging UAV technology for rotary-wing courier services. Suspended due to Turkish Aviation Laws.',
    icon: Plane,
    tags: ['TensorFlow', 'AI', 'Business Development', 'Aviation Tech'],
    color: 'primary',
    stats: ['Start-up Owner', 'Jan 2021 - Dec 2022', 'Innovation Focus'],
    details: 'Led FlyBee Delivery from concept to execution, focusing on innovative UAV courier solutions. Developed business models, built diverse teams, and implemented advanced AI technologies.',
    highlights: [
      'Developed robust business model for aviation delivery industry',
      'Led diverse team fostering innovation culture',
      'Implemented TensorFlow, AI, and ML for operational efficiency',
      'Conducted financial analysis and account management',
      'Navigated complex aviation regulatory landscape',
      'Project suspended due to Turkish aviation law challenges',
    ],
  },
] as const;
