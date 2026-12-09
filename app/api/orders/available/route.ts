import { canTaskerDeliver } from '@/lib/delivery-policy';
import { User } from '@/models/user';
import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/db';
import {Order} from "@/models/order"
import {auth} from '@/lib/auth'; 
import Tasker from '@/models/tasker';
import { getTaskerOrderModeFilter } from '@/lib/test-orders';
import { TASKER_SEARCH_TIMEOUT_MS } from '@/lib/order-tracking';
import { applyCurrentSessionOrderScope, getActiveAcademicSession, NoActiveOrderSessionError } from '@/lib/orders/order-session-scope';
import { TASKER_AVAILABLE_ORDER_FIELDS } from '@/lib/orders/order-list-fields';

export async function GET(request: NextRequest) {
  try {
    await connectDB();

    // Get the session
    const session = await auth.api.getSession({
      headers: request.headers,
    });

    if (!session || !session.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const tasker = session.user.taskerId
      ? await Tasker.findById(session.user.taskerId).select('taskerMode isVerified').lean()
      : null;

    // Fetch all pending tasks that don't belong to the current user
    const currentSession = await getActiveAcademicSession();
    const availableTasks = await Order.find(applyCurrentSessionOrderScope({
      status: 'pending',
      $and: [{ $or: [
        { source: 'telegram_staff' },
        { taskerSearchStartedAt: { $gt: new Date(Date.now() - TASKER_SEARCH_TIMEOUT_MS) } },
        { taskerSearchStartedAt: { $exists: false }, createdAt: { $gt: new Date(Date.now() - TASKER_SEARCH_TIMEOUT_MS) } },
      ] }, getTaskerOrderModeFilter(tasker || undefined)],
      // userId: { $ne: session.user.id }, // Exclude user's own tasks
    }, currentSession))
      .select(TASKER_AVAILABLE_ORDER_FIELDS)
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    const account = await User.findById(session.user.id).select('gender').lean();
    return NextResponse.json(availableTasks.filter(order => canTaskerDeliver(order, account?.gender)));
  } catch (error) {
    if (error instanceof NoActiveOrderSessionError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error('[Available Tasks GET Error]:', error);
    return NextResponse.json(
      { error: 'Failed to fetch available tasks' },
      { status: 500 }
    );
  }
}
