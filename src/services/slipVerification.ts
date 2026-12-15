import jsQR from 'jsqr';
import { auth } from '../firebase';
import { getFirebaseAuthHeaders } from './authHeaders';
import { applyServerSubscriptionSnapshot } from './subscriptionService';
import { applyServerByokUsageSnapshot, type ByokCycleInfo, type ByokDailyUsage } from './byokService';
import type { UserSubscriptionState } from '../types/subscription';

export interface SlipPurchaseRequest {
  itemType: 'tier' | 'lifetime' | 'topup';
  tierId?: 'STARTER' | 'BASIC' | 'PLUS';
  billingCycle?: 'monthly' | 'annual';
  lifetimePackageId?: 'ALL_PAGES' | 'BYOK_UNLIMITED' | 'ALL_IN_ONE';
  topupAmount?: number;
}

export interface SlipVerificationResult {
  success: boolean;
  message: string;
  transRef?: string;
  amount?: number;
  timestamp?: number;
  subscription?: UserSubscriptionState;
}

/**
 * Reads Bank QR Code from uploaded slip image using jsQR (sent as an anti-replay signal to server)
 */
export async function readQrFromImage(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);
        if (code && code.data) {
          resolve(code.data);
        } else {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = e.target?.result as string;
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function compressImageToBase64(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const MAX_SIZE = 1000;

        if (width > height) {
          if (width > MAX_SIZE) {
            height *= MAX_SIZE / width;
            width = MAX_SIZE;
          }
        } else {
          if (height > MAX_SIZE) {
            width *= MAX_SIZE / height;
            height = MAX_SIZE;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);

        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.onerror = () => resolve(null);
      img.src = e.target?.result as string;
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

/**
 * Server-Authoritative PromptPay Slip Verification & Atomic Fulfillment.
 * - Never trusts client price or writes directly to Firestore from the browser.
 * - Server enforces catalog pricing, 3-layer fail-closed duplicate checks, AI Vision verification,
 *   and atomic Firestore transaction crediting/tier upgrade.
 */
export async function verifyPaymentSlip(
  file: File,
  purchase: SlipPurchaseRequest
): Promise<SlipVerificationResult> {
  const user = auth.currentUser;
  if (!user) {
    return { success: false, message: 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนชำระเงิน' };
  }

  const [rawQr, imageUrl] = await Promise.all([
    readQrFromImage(file),
    compressImageToBase64(file),
  ]);

  if (!imageUrl) {
    return {
      success: false,
      message: '⛔ ไม่สามารถอ่านไฟล์รูปภาพสลิปได้ กรุณาเลือกไฟล์ JPG หรือ PNG ใหม่',
    };
  }

  try {
    const verifyRes = await fetch('/api/verify-slip', {
      method: 'POST',
      headers: await getFirebaseAuthHeaders(),
      body: JSON.stringify({
        imageUrl,
        rawQr: rawQr ? rawQr.trim() : null,
        itemType: purchase.itemType,
        tierId: purchase.tierId,
        billingCycle: purchase.billingCycle,
        lifetimePackageId: purchase.lifetimePackageId,
        topupAmount: purchase.topupAmount,
      }),
    });

    const data = await verifyRes.json().catch(() => null);

    if (!verifyRes.ok || !data || !data.success || !data.isValid) {
      return {
        success: false,
        message:
          data?.message ||
          (data?.reason ? `⛔ สลิปไม่ถูกต้อง: ${data.reason}` : '⛔ เกิดข้อผิดพลาดในการตรวจสอบสลิป กรุณาลองใหม่อีกครั้ง'),
      };
    }

    let updatedSub: UserSubscriptionState | undefined;
    if (data.subscription) {
      updatedSub = applyServerSubscriptionSnapshot(data.subscription as UserSubscriptionState);
    }
    if (data.byokUsage && user.uid) {
      applyServerByokUsageSnapshot(
        data.byokUsage as Partial<ByokDailyUsage>,
        user.uid,
        data.byokCycle as Partial<ByokCycleInfo> | undefined
      );
    }

    return {
      success: true,
      message: data.message || '✅ ตรวจสอบสลิปโอนเงินสำเร็จ! อัปเดตสิทธิ์การใช้งานเรียบร้อยแล้ว',
      transRef: data.transRef,
      amount: data.amount,
      timestamp: data.timestamp || Date.now(),
      subscription: updatedSub,
    };
  } catch (e) {
    console.error('Error verifying slip with server:', e);
    return {
      success: false,
      message: '⛔ ไม่สามารถเชื่อมต่อระบบตรวจสอบสลิปได้ กรุณาลองใหม่อีกครั้ง',
    };
  }
}
