import { sendResponse } from "../../helpers/sql/global.helper.js";
import pool from "../../config/postgresDB.js";
import { DAILY_TASKS_TYPES } from "../../constants/dailyTask.constant.js";
import {
  createTaskService,
  getAllEmployeesPerformanceService,
} from "../../services/sql/daily_task.service.js";
import {
  getFromCache,
  setCache,
  clearCache,
} from "../../services/product.cache.service.js";

export const createTask = async (req, res) => {
  try {
    const {
      description,
      department,
      task_type,
      due_date,
      user_id,
      schedule_type = "DAILY",
      schedule_days = [],
      schedule_dates = [],
    } = req.body;
    console.log("Received request body:", req.body); // Debugging line

    const normalizedTaskType = String(task_type || "")
      .trim()
      .toLowerCase();
    const normalizedScheduleType = String(schedule_type || "")
      .trim()
      .toUpperCase();

    //  required field validation
    if (!description || !department || !normalizedTaskType || !user_id) {
      return sendResponse({
        res,
        statusCode: 400,
        message:
          "Missing required fields: description, department, task_type, due_date",
      });
    }

    if (!DAILY_TASKS_TYPES.includes(normalizedTaskType)) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Invalid task type",
      });
    }

    if (normalizedTaskType === DAILY_TASKS_TYPES[1] && !due_date) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Due date is required for delegation tasks",
      });
    }
    // cache key for all tasks
    const cacheKey = `daily-tasks:${normalizedTaskType}`;
    const employeeCacheKey = `employee-daily-tasks:${user_id}`;

    const days = [...new Set((schedule_days || []).map(Number))];
    const dates = [...new Set((schedule_dates || []).map(Number))];

    if (normalizedTaskType === "daily_task") {
      if (!["DAILY", "WEEKLY", "MONTHLY"].includes(normalizedScheduleType)) {
        return sendResponse({
          res,
          statusCode: 400,
          message: "Invalid schedule type for daily tasks",
        });
      }
      if (
        normalizedScheduleType === "WEEKLY" &&
        (!days.length ||
          days.some((day) => !Number.isInteger(day) || day < 1 || day > 7))
      ) {
        return sendResponse({
          res,
          statusCode: 400,
          message: "Select valid weekdays from 1 to 7",
        });
      }
      if (
        normalizedScheduleType === "MONTHLY" &&
        (!dates.length ||
          dates.some(
            (date) => !Number.isInteger(date) || date < 1 || date > 31,
          ))
      ) {
        return sendResponse({
          res,
          statusCode: 400,
          message: "Select valid monthly dates from 1 to 31",
        });
      }
    }

    const result = await createTaskService({
      description,
      department,
      task_type: normalizedTaskType,
      due_date,
      user_id,
      schedule_type:
        normalizedTaskType === "daily_task" ? normalizedScheduleType : "DAILY",
      schedule_days: normalizedTaskType === "daily_task" ? days : [],
      schedule_dates: normalizedTaskType === "daily_task" ? dates : [],
    });
    clearCache(cacheKey);
    clearCache(employeeCacheKey);
    return sendResponse({
      res,
      statusCode: 201,
      message: "Task created successfully",
      data: result.rows,
    });
  } catch (err) {
    console.error(err || "Internal server error during create task");
    return sendResponse({
      res,
      statusCode: 500,
      message: `${err.message || "Internal server error during create task"}`,
    });
  }
};

export const getAllTasks = async (req, res) => {
  try {
    const { taskType } = req.query;
    console.log("tasktype", taskType);
    if (!taskType || !DAILY_TASKS_TYPES.includes(taskType)) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Valid taskType is required",
      });
    }

    // separate cache key for each task type
    const cacheKey = `daily-tasks:${taskType}`;
    const cachedData = getFromCache(cacheKey);
    if (cachedData !== null) {
      return sendResponse({
        res,
        statusCode: 200,
        message: "Tasks fetched successfully",
        data: cachedData,
      });
    }
    console.log("Daily Tasks Cache MISS:", cacheKey);

    const query = `
     SELECT * FROM daily_tasks
     WHERE task_type = $1
     AND is_active = TRUE
     ORDER BY created_at DESC`;

    const result = await pool.query(query, [taskType]);

    // store in cache for 12 hour
    setCache(cacheKey, result.rows, 12 * 60 * 1000);

    return sendResponse({
      res,
      statusCode: 200,
      message: "Tasks fetched successfully",
      data: result.rows,
    });
  } catch (err) {
    console.error(err || "Internal server error during get all tasks");
    return sendResponse({
      res,
      statusCode: 500,
      message: `${err.message || "Internal server error during get all tasks"}`,
    });
  }
};

export const deleteTask = async (req, res) => {
  try {
    const { taskId } = req.params;
    const task_id = taskId;
    console.log("task id", task_id);

    if (!task_id) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Task ID is required",
      });
    }
    const query = `DELETE FROM daily_tasks WHERE id = $1 RETURNING *`;
    const result = await pool.query(query, [task_id]);

    if (result.rowCount === 0) {
      return sendResponse({
        res,
        statusCode: 404,
        message: "Task not found",
      });
    }
    const deletedTask = result.rows[0];
    const tasktype = deletedTask.task_type;

    const cacheKey = `daily-tasks:${tasktype}`;
    const employeeCacheKey = `employee-daily-tasks:${deletedTask.user_id}`;

    clearCache(cacheKey);
    clearCache(employeeCacheKey);
    return sendResponse({
      res,
      statusCode: 200,
      message: "Task deleted successfully",
      data: result.rows[0],
    });
  } catch (err) {
    console.error(err || "Internal server error during delete task");
    return sendResponse({
      res,
      statusCode: 500,
      message: `${err.message || "Internal server error during delete task"}`,
    });
  }
};

export const updateTask = async (req, res) => {
  try {
    const { taskId } = req.params;

    if (!taskId) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Task ID is required",
      });
    }

    const existingResult = await pool.query(
      `SELECT * FROM daily_tasks WHERE id = $1`,
      [taskId],
    );

    if (!existingResult.rowCount) {
      return sendResponse({
        res,
        statusCode: 404,
        message: "Task not found",
      });
    }

    const existing = existingResult.rows[0];
    const body = req.body;

    const finalTaskType = String(body.task_type ?? existing.task_type)
      .trim()
      .toLowerCase();

    const finalScheduleType = String(
      body.schedule_type ?? existing.schedule_type ?? "DAILY",
    )
      .trim()
      .toUpperCase();

    const finalDays = (body.schedule_days ?? existing.schedule_days ?? []).map(
      Number,
    );

    const finalDates = (
      body.schedule_dates ??
      existing.schedule_dates ??
      []
    ).map(Number);

    if (!DAILY_TASKS_TYPES.includes(finalTaskType)) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Invalid task type",
      });
    }

    if (
      finalTaskType === "delegation_task" &&
      !(body.due_date ?? existing.due_date)
    ) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Due date is required for delegation tasks",
      });
    }

    if (finalTaskType === "daily_task") {
      if (!["DAILY", "WEEKLY", "MONTHLY"].includes(finalScheduleType)) {
        return sendResponse({
          res,
          statusCode: 400,
          message: "Invalid schedule type",
        });
      }

      if (
        finalScheduleType === "WEEKLY" &&
        (!finalDays.length ||
          finalDays.some((day) => !Number.isInteger(day) || day < 1 || day > 7))
      ) {
        return sendResponse({
          res,
          statusCode: 400,
          message: "Valid weekdays are required for weekly tasks",
        });
      }

      if (
        finalScheduleType === "MONTHLY" &&
        (!finalDates.length ||
          finalDates.some(
            (date) => !Number.isInteger(date) || date < 1 || date > 31,
          ))
      ) {
        return sendResponse({
          res,
          statusCode: 400,
          message: "Valid monthly dates are required for monthly tasks",
        });
      }
    }

    const finalDescription = body.description ?? existing.description;
    const finalDepartment = body.department ?? existing.department;

    if (!finalDescription || !finalDepartment) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Description and department are required",
      });
    }

    const finalDueDate =
      body.due_date !== undefined ? body.due_date : existing.due_date;

    const result = await pool.query(
      `
      UPDATE daily_tasks
      SET
        description = $1,
        department = $2,
        task_type = $3,
        due_date = $4,
        schedule_type = $5,
        schedule_days = $6,
        schedule_dates = $7,
        updated_at = NOW()
      WHERE id = $8
      RETURNING *;
      `,
      [
        finalDescription,
        finalDepartment,
        finalTaskType,
        finalDueDate,
        finalTaskType === "daily_task" ? finalScheduleType : "DAILY",
        finalTaskType === "daily_task" && finalScheduleType === "WEEKLY"
          ? [...new Set(finalDays)]
          : [],
        finalTaskType === "daily_task" && finalScheduleType === "MONTHLY"
          ? [...new Set(finalDates)]
          : [],
        taskId,
      ],
    );

    const updatedTask = result.rows[0];

    // Admin cache clear
    clearCache(`daily-tasks:${existing.task_type}`);
    clearCache(`daily-tasks:${updatedTask.task_type}`);

    // Employee cache clear
    clearCache(`employee-daily-tasks:${existing.user_id}`);
    clearCache(`employee-daily-tasks:${updatedTask.user_id}`);
    return sendResponse({
      res,
      statusCode: 200,
      message: "Task updated successfully",
      data: result.rows[0],
    });
  } catch (err) {
    console.error("Update task error:", err);

    return sendResponse({
      res,
      statusCode: 500,
      message: err.message || "Internal server error during update task",
    });
  }
};

export const getTasksByUserId = async (req, res) => {
  try {
    const { userID } = req.user;

    if (!userID) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "User ID is required",
      });
    }

    // check whether data is available in cache
    const cacheKey = `employee-daily-tasks:${userID}`;
    const cachedData = getFromCache(cacheKey);
    if(cachedData !== null) console.log("data coming from console")
    if (cachedData !== null) {
      return sendResponse({
        res,
        statusCode: 200,
        message: "Data coming from cache",
        data: cachedData,
      });
    }

    const query = `
      WITH today AS (
        SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS task_date
      )
      SELECT t.*
      FROM daily_tasks t
      CROSS JOIN today d
      WHERE
        t.user_id = $1
        AND t.task_type = 'daily_task'
        AND COALESCE(t.is_active, TRUE) = TRUE
        AND t.start_date::date <= d.task_date

        AND (
          COALESCE(t.schedule_type, 'DAILY') = 'DAILY'

          OR (
            t.schedule_type = 'WEEKLY'
            AND EXTRACT(ISODOW FROM d.task_date)::integer
                = ANY(COALESCE(t.schedule_days, ARRAY[]::integer[]))
          )

          OR (
            t.schedule_type = 'MONTHLY'
            AND EXISTS (
              SELECT 1
              FROM unnest(
                COALESCE(t.schedule_dates, ARRAY[]::integer[])
              ) AS selected_dates(day_number)
              WHERE LEAST(
                selected_dates.day_number,
                EXTRACT(
                  DAY FROM (
                    date_trunc('month', d.task_date)
                    + INTERVAL '1 month - 1 day'
                  )
                )::integer
              ) = EXTRACT(DAY FROM d.task_date)::integer
            )
          )
        )

        AND EXTRACT(DOW FROM d.task_date) <> 0

        AND NOT EXISTS (
          SELECT 1
          FROM company_holidays h
          WHERE h.holiday_date = d.task_date
        )

      ORDER BY t.created_at DESC;
    `;

    const result = await pool.query(query, [userID]);
    // set cache for 5 hour
    setCache(cacheKey, result.rows, 5 * 60 * 60 * 1000);
    return sendResponse({
      res,
      statusCode: 200,
      message: "Today's scheduled tasks fetched successfully",
      data: result.rows,
    });
  } catch (err) {
    console.error("Get tasks by user ID error:", err);

    return sendResponse({
      res,
      statusCode: 500,
      message: err.message || "Internal server error",
    });
  }
};

export const completeDailyTask = async (req, res) => {
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    const { taskId } = req.body;
    const { userID } = req.user || {};

    // 1. Basic validation
    if (!taskId) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Task ID is required",
      });
    }

    if (!userID) {
      return sendResponse({
        res,
        statusCode: 401,
        message: "Unauthorized user",
      });
    }

    await client.query("BEGIN");
    transactionStarted = true;

    // 2. Lock task row
    const checkResult = await client.query(
      `
      SELECT
        id,
        user_id,
        task_type,
        is_active,
        start_date,
        effective_due_date,
        schedule_type,
        schedule_days,
        schedule_dates
      FROM daily_tasks
      WHERE id = $1
        AND user_id = $2
      FOR UPDATE
      `,
      [taskId, userID],
    );

    if (checkResult.rowCount === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return sendResponse({
        res,
        statusCode: 404,
        message: "Task not found",
      });
    }

    const taskData = checkResult.rows[0];

    const taskType = String(taskData.task_type || "")
      .trim()
      .toLowerCase();

    // 3. Validate task type
    if (!DAILY_TASKS_TYPES.includes(taskType)) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return sendResponse({
        res,
        statusCode: 400,
        message: "Invalid task type",
      });
    }

    // 4. Validate active status
    if (!taskData.is_active) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return sendResponse({
        res,
        statusCode: 409,
        message:
          taskType === "delegation_task"
            ? "Delegation task is already completed"
            : "This task is inactive",
      });
    }

    let taskDate;

    // 5. Get task completion date
    if (taskType === "daily_task") {
      const dateResult = await client.query(`
        SELECT
          (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS task_date
      `);

      taskDate = dateResult.rows[0].task_date;
    } else {
      taskDate = taskData.effective_due_date;
    }

    if (!taskDate) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return sendResponse({
        res,
        statusCode: 400,
        message: "Task date is missing",
      });
    }

    // 6. Validate daily task schedule
    if (taskType === "daily_task") {
      const scheduleType = String(taskData.schedule_type || "DAILY")
        .trim()
        .toUpperCase();

      const scheduleDays = (taskData.schedule_days || []).map(Number);

      const scheduleDates = (taskData.schedule_dates || []).map(Number);

      if (!["DAILY", "WEEKLY", "MONTHLY"].includes(scheduleType)) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return sendResponse({
          res,
          statusCode: 400,
          message: "Invalid task schedule",
        });
      }

      // Check whether today is an actual scheduled date
      const scheduleResult = await client.query(
        `
        SELECT (
          -- Task must have started
          $1::date >= $2::date

          -- Sunday is excluded
          AND EXTRACT(ISODOW FROM $1::date)::integer <> 7

          -- Company holidays are excluded
          AND NOT EXISTS (
            SELECT 1
            FROM company_holidays h
            WHERE h.holiday_date = $1::date
          )

          -- Schedule validation
          AND (
            -- Every working day
            $3::text = 'DAILY'

            OR

            -- Selected weekdays only
            (
              $3::text = 'WEEKLY'
              AND EXTRACT(ISODOW FROM $1::date)::integer
                  = ANY($4::integer[])
            )

            OR

            -- Selected monthly dates
            -- Missing dates fall back to month's last day
            (
              $3::text = 'MONTHLY'
              AND EXISTS (
                SELECT 1
                FROM unnest($5::integer[]) AS selected_dates(day_number)
                WHERE LEAST(
                  selected_dates.day_number,
                  EXTRACT(
                    DAY FROM (
                      date_trunc('month', $1::date)
                      + INTERVAL '1 month - 1 day'
                    )
                  )::integer
                ) = EXTRACT(DAY FROM $1::date)::integer
              )
            )
          )
        ) AS is_scheduled
        `,
        [
          taskDate,
          taskData.start_date,
          scheduleType,
          scheduleDays,
          scheduleDates,
        ],
      );

      if (!scheduleResult.rows[0].is_scheduled) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return sendResponse({
          res,
          statusCode: 400,
          message: "This task is not scheduled for today",
        });
      }
    }

    // 7. Insert completion log
    const result = await client.query(
      `
      INSERT INTO daily_tasks_logs
        (task_id, task_type, task_date, completed_at)
      VALUES
        ($1, $2, $3, NOW())
      RETURNING *
      `,
      [taskId, taskType, taskDate],
    );

    // 8. Deactivate completed delegation task
    if (taskType === "delegation_task") {
      await client.query(
        `
        UPDATE daily_tasks
        SET
          is_active = FALSE,
          updated_at = NOW()
        WHERE id = $1
        `,
        [taskId],
      );
    }

    // 9. Commit transaction
    await client.query("COMMIT");
    transactionStarted = false;

    return sendResponse({
      res,
      statusCode: 200,
      message: "Task completed successfully",
      data: result.rows[0],
    });
  } catch (err) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Complete task error:", err);

    if (err.code === "23505") {
      return sendResponse({
        res,
        statusCode: 409,
        message: "Task is already completed for today",
      });
    }

    return sendResponse({
      res,
      statusCode: 500,
      message: err.message || "Internal server error",
    });
  } finally {
    client.release();
  }
};

export const getPerformanceOfEmployee = async (req, res) => {
  try {
    const { startDate, endDate, userID } = req.query;

    // 1. VALIDATION
    if (!userID || !startDate || !endDate) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "userID, startDate and endDate are required",
      });
    }

    const normalizedUserID = String(userID).trim();

    const isValidDate = (date) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;

      const parsed = new Date(`${date}T00:00:00Z`);

      return (
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === date
      );
    };

    if (!isValidDate(startDate) || !isValidDate(endDate)) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Invalid date format. Use YYYY-MM-DD",
      });
    }

    if (startDate > endDate) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Start date cannot be after end date",
      });
    }

    // 2. FETCH PERFORMANCE OCCURRENCES
    const query = `
      WITH date_range AS (
        SELECT d::date AS task_date
        FROM generate_series(
          $2::date::timestamp,
          $3::date::timestamp,
          INTERVAL '1 day'
        ) AS d
      ),

      daily_occurrences AS (
        SELECT
          t.id AS task_id,
          t.description AS task_name,
          t.user_id AS assigned_to,
          t.department,
          dr.task_date,
          'daily_task' AS task_type

        FROM daily_tasks t
        CROSS JOIN date_range dr

        WHERE
          t.user_id = $1
          AND t.task_type = 'daily_task'

          -- Task must have started
          AND t.start_date::date <= dr.task_date

          -- Active tasks show scheduled occurrences.
          -- Inactive tasks retain only previously completed occurrences.
          AND (
            t.is_active = TRUE
            OR EXISTS (
              SELECT 1
              FROM daily_tasks_logs l
              WHERE l.task_id = t.id
                AND l.task_type = 'daily_task'
                AND l.task_date = dr.task_date
            )
          )

          -- Exclude Sundays
          AND EXTRACT(ISODOW FROM dr.task_date)::integer <> 7

          -- Exclude company holidays
          AND NOT EXISTS (
            SELECT 1
            FROM company_holidays h
            WHERE h.holiday_date = dr.task_date
          )

          -- Schedule-wise occurrence filtering
          AND (
            -- DAILY: Every working day
            COALESCE(t.schedule_type, 'DAILY') = 'DAILY'

            OR

            -- WEEKLY: Only selected weekdays
            (
              t.schedule_type = 'WEEKLY'
              AND EXTRACT(ISODOW FROM dr.task_date)::integer
                  = ANY(
                    COALESCE(
                      t.schedule_days,
                      ARRAY[]::integer[]
                    )
                  )
            )

            OR

            -- MONTHLY: Only selected dates.
            -- If selected date doesn't exist in a month,
            -- use the month's last date.
            (
              t.schedule_type = 'MONTHLY'
              AND EXISTS (
                SELECT 1
                FROM unnest(
                  COALESCE(
                    t.schedule_dates,
                    ARRAY[]::integer[]
                  )
                ) AS selected_dates(day_number)

                WHERE LEAST(
                  selected_dates.day_number,
                  EXTRACT(
                    DAY FROM (
                      date_trunc('month', dr.task_date)
                      + INTERVAL '1 month - 1 day'
                    )
                  )::integer
                ) = EXTRACT(DAY FROM dr.task_date)::integer
              )
            )
          )
      ),

      delegation_occurrences AS (
        SELECT
          t.id AS task_id,
          t.description AS task_name,
          t.user_id AS assigned_to,
          t.department,
          COALESCE(t.effective_due_date, t.due_date) AS task_date,
          'delegation_task' AS task_type

        FROM daily_tasks t

        WHERE
          t.user_id = $1
          AND t.task_type = 'delegation_task'
          AND t.start_date::date <= $3::date
          AND COALESCE(t.effective_due_date, t.due_date) >= $2::date
      ),

      all_occurrences AS (
        SELECT * FROM daily_occurrences

        UNION ALL

        SELECT * FROM delegation_occurrences
      ),

      performance_logs AS (
        SELECT
          o.task_id,
          o.task_name,
          o.assigned_to,
          o.department,
          o.task_date,
          o.task_type,

          CASE
            WHEN l.id IS NOT NULL THEN 'COMPLETED'
            ELSE 'NOT_COMPLETED'
          END AS status,

          l.completed_at

        FROM all_occurrences o

        LEFT JOIN daily_tasks_logs l
          ON l.task_id = o.task_id
          AND l.task_type = o.task_type
          AND (
            (
              o.task_type = 'daily_task'
              AND l.task_date = o.task_date
            )
            OR
            (
              o.task_type = 'delegation_task'
            )
          )
      )

      SELECT
        task_id,
        task_name,
        assigned_to,
        department,
        task_date,
        task_type,
        status,
        completed_at

      FROM performance_logs

      ORDER BY task_date ASC, task_id ASC;
    `;

    const result = await pool.query(query, [
      normalizedUserID,
      startDate,
      endDate,
    ]);

    // 3. FORMAT PERFORMANCE LOGS
    const performanceLogs = result.rows.map((row) => ({
      taskID: String(row.task_id),
      taskName: row.task_name,
      assignedTo: row.assigned_to,
      department: row.department,
      taskDate: row.task_date,
      taskType: row.task_type,
      status: row.status,
      completedAt: row.completed_at,
    }));

    // 4. SUMMARY
    const assigned = performanceLogs.length;

    const completed = performanceLogs.filter(
      (task) => task.status === "COMPLETED",
    ).length;

    const pending = assigned - completed;

    const todayIndia = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata",
    });

    const overdueTasks = performanceLogs.filter(
      (task) =>
        task.status === "NOT_COMPLETED" &&
        String(task.taskDate).slice(0, 10) < todayIndia,
    );

    const completionPercentage =
      assigned > 0 ? Number(((completed / assigned) * 100).toFixed(2)) : 0;

    const pendingTasks = performanceLogs.filter(
      (task) => task.status === "NOT_COMPLETED",
    );

    // 5. FINAL RESPONSE
    return sendResponse({
      res,
      statusCode: 200,
      message: "Employee performance fetched successfully",
      data: {
        userID: normalizedUserID,
        startDate,
        endDate,

        summary: {
          assigned,
          completed,
          pending,
          overdue: overdueTasks.length,
          onTime: 0,
          late: 0,
          completionPercentage,
          score: completionPercentage,
        },

        pendingTasks,
        logs: performanceLogs,
      },
    });
  } catch (error) {
    console.error("Get employee performance error:", error);

    return sendResponse({
      res,
      statusCode: 500,
      message:
        error.message ||
        "Internal server error while fetching employee performance",
    });
  }
};

export const getAllActiveDelegationTask = async (req, res) => {
  try {
    const { userID } = req.user;

    if (!userID) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "user ID is required ",
      });
    }

    const query = `
    SELECT dt.* FROM daily_tasks dt
    WHERE dt.user_id = $1
    AND dt.task_type = 'delegation_task'
    AND dt.is_active = TRUE
    AND NOT EXISTS(
    SELECT 1
    FROM daily_tasks_logs dl
    WHERE dl.task_id = dt.id
    AND dl.task_type = 'delegation_task')
    ORDER BY dt.due_date ASC, dt.created_at DESC;
    `;

    const result = await pool.query(query, [userID]);
    console.log("resultsss :", result.rows);
    return sendResponse({
      res,
      statusCode: 200,
      message: "Active delegation tasks fetced successfully",
      data: result.rows,
    });
  } catch (err) {
    console.error("Get active delegation tasks error:", err);

    return sendResponse({
      res,
      statusCode: 500,
      message: err.message || "Internal server error",
    });
  }
};

export const getAllEmployeesPerformance = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    // DATE VALIDATION
    if (!startDate || !endDate) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "startDate and endDate are required",
      });
    }

    const isValidDate = (date) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return false;
      }

      const parsed = new Date(`${date}T00:00:00Z`);

      return (
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === date
      );
    };

    if (!isValidDate(startDate) || !isValidDate(endDate)) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Invalid date format. Use YYYY-MM-DD",
      });
    }

    if (startDate > endDate) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Start date cannot be after end date",
      });
    }

    // FETCH ALL EMPLOYEES PERFORMANCE
    const data = await getAllEmployeesPerformanceService({
      startDate,
      endDate,
    });

    return sendResponse({
      res,
      statusCode: 200,
      message: "All employees performance fetched successfully",
      data,
    });
  } catch (error) {
    console.error("Get all employees performance error:", error);

    return sendResponse({
      res,
      statusCode: 500,
      message:
        error.message ||
        "Internal server error while fetching all employees performance",
    });
  }
};
