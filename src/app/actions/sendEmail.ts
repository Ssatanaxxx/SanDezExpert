"use server";

import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { headers } from "next/headers";
import { Resend } from "resend";
import z from "zod";

const schema = z.object({
  userName: z
    .string()
    .min(2, "Имя слишком короткое")
    .max(50, "Имя слишком длинное")
    .trim(),
  userPhone: z
    .string()
    .min(10, "Номер телефона слишком короткий")
    .max(20, "Номер слишком длинный")
    .regex(/^[+0-9\s-]+$/, "Неверный формат телефона"),
  serviceName: z.string().max(500, "Сообщение слишком длинное").optional(),
});

// const redis = new Redis({
//   url: process.env.UPSTASH_REDIS_REST_URL!,
//   token: process.env.UPSTASH_REDIS_REST_TOKEN!,
// });

// const resend = new Resend(process.env.RESEND_API_KEY!);

// const ratelimit = new Ratelimit({
//   redis: redis,
//   limiter: Ratelimit.slidingWindow(1, "60 s"),
// });

export async function handleOrder(formData: FormData) {
  const redisURL = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const resendKey = process.env.RESEND_API_KEY;

  if (!redisToken || !redisURL || !resendKey) {
    console.error("Жуть, какая ошибка, ключи не дошли до моего сервера", {
      hasUrl: !!redisURL,
      hasToken: !!redisToken,
      hasResend: !!resendKey
    })
    return {error: "Внутреняя ошибка конфигураций сервера"};
  }

  const redis = new Redis({url: redisURL, token: redisToken});
  const resend = new Resend(resendKey)

  const ratelimit = new Ratelimit({
    redis: redis,
    limiter: Ratelimit.slidingWindow(1, "60s")
  })
  const botTrap = formData.get("website_trap");
  if (botTrap) return { success: true };

  const ip = (await headers()).get("x-forwarded-for") ?? "127.0.0.1";
  const { success } = await ratelimit.limit(ip);

  if (!success) {
    return { error: "Заявка уже отправлена. Повторите через минуту." };
  }

  const rawData = {
    userName: formData.get("userName"),
    userPhone: formData.get("userPhone"),
    serviceName: formData.get("serviceName"),
  };

  const validatedFields = schema.safeParse(rawData);

  if (!validatedFields.success) {
    return {
      error:
        // validatedFields.error.flatten().fieldErrors.userName?.[0] ||
        // validatedFields.error.flatten().fieldErrors.userPhone?.[0] ||
        "Ошибка в заполнении данных",
    };
  }

  const { userName, userPhone, serviceName } = validatedFields.data;
  const finalService = serviceName || "Не указана";

  try {
    const telegramPromise = (async () => {
      try {
        const token = process.env.TELEGRAM_BOT_TOKEN;
        const chatId = process.env.TELEGRAM_CHAT_ID;

        if (!token || !chatId) {
          console.error("ОШИБКА TELEGRAM: Не заданы переменные TELEGRAM_BOT_TOKEN или TELEGRAM_CHAT_ID в env, не уверен точно");
          return null;
        }

        const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: ` <b>Новый заказ!</b>\n\n <b>Имя:</b> ${userName}\n <b>Телефон:</b> ${userPhone}\n <b>Услуга:</b> ${finalService}`,
            parse_mode: "HTML",
          }),
        });

        if (!response.ok) {
          const errorData = await response.json();
          console.error("Telegram API вернул ошибку:", errorData);
        }

        return response;
      } catch (tgError) {
        console.error("Сетевая ошибка при запросе к Telegram:", tgError);
        return null;
      }
    })();

    const emailPromise = (async () => {
      try {
        return await resend.emails.send({
          from: "SandezExpert <info@sandezexpert.kz>",
          to: ["sandezexpert@gmail.com"],
          subject: `Новая заявка: ${userName} | SANDEZEXPERT`,
          html: `
            <div style="font-family: sans-serif; padding: 20px; border: 1px solid #eee;">
              <h2 style="color: #0066FF;">Новая заявка с сайта SANDEZEXPERT.kz</h2>
              <p><strong>Имя:</strong> ${userName}</p>
              <p><strong>Телефон:</strong> ${userPhone}</p>
              <p><strong>Услуга/Сообщение:</strong> ${finalService}</p>
            </div>
          `,
        });
      } catch (resendError) {
        console.error("ОШИБКА RESEND (Почта не ушла):", resendError);
        return null;
      }
    })();

    await Promise.all([telegramPromise, emailPromise]);

    return { success: true };
  } catch (err) {
    console.error("Глобальная ошибка Server Action:", err);
    return { error: "Ошибка сервера при отправке. Попробуйте позже." };
  }
}

// export async function testTelegram() {
//   const token = process.env.TELEGRAM_BOT_TOKEN;
//   const chatId = process.env.TELEGRAM_CHAT_ID;

//   if (!token || !chatId) {
//     return { error: "Переменные окружения Telegram не настроены" };
//   }

//   try {
//     const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
//       method: "POST",
//       headers: { "Content-Type": "application/json" },
//       body: JSON.stringify({
//         chat_id: chatId,
//         text: "Система уведомлений SANDEZEXPERT активна!",
//       }),
//     });

//     const data = await res.json();
//     return data;
//   } catch (err) {
//     console.error("Ошибка в testTelegram:", err);
//     return { error: "Не удалось отправить тестовое сообщение" };
//   }
// }